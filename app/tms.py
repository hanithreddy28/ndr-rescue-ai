"""TMS boundary: rate limiting, retry and stable idempotency."""
import hashlib
import random
import threading
import time
from collections import defaultdict, deque
import httpx

BASE_URL = "https://d2fx6o52qv8n2b.cloudfront.net"
class TMSError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)

class RateLimiter:
    def __init__(self, limit=30, window=60):
        self.limit, self.window = limit, window
        self.calls = defaultdict(deque)
        self.lock = threading.Lock()
    def wait(self, key):
        while True:
            with self.lock:
                q = self.calls[key]
                now = time.monotonic()
                while q and q[0] <= now-self.window:
                    q.popleft()
                if len(q) < self.limit:
                    q.append(now)
                    return
                delay = max(.05, q[0]+self.window-now+.03)
            time.sleep(delay)

limiter = RateLimiter()
class TMS:
    def __init__(self, key, base=BASE_URL, transport=None):
        self.key, self.base, self.transport = key, base.rstrip("/"), transport
        self.key_id = hashlib.sha256(key.encode()).hexdigest()
    def request(self, method, path, *, params=None, data=None, operation=None):
        headers = {"Authorization": "Bearer "+self.key}
        if operation:
            headers["Idempotency-Key"] = operation
        # No automatic retries for unprotected writes.
        attempts = 5 if method == "GET" or operation else 1
        for attempt in range(attempts):
            limiter.wait(self.key_id)
            try:
                with httpx.Client(timeout=18, transport=self.transport) as client:
                    response = client.request(method, self.base+path, headers=headers, params=params, json=data)
                if response.is_success:
                    return response.json() if response.content else {}
                status = response.status_code
                if status not in (408, 429, 500, 502, 503, 504):
                    raise TMSError(status, "TMS rejected the request (HTTP %s)" % status)
                retry_after = response.headers.get("Retry-After", "")
                delay = float(retry_after) if retry_after.isdigit() else min(8, .5*2**attempt)+random.random()*.3
            except (httpx.RequestError, ValueError):
                delay = min(8, .5*2**attempt)
            if attempt < attempts-1:
                time.sleep(delay)
        raise TMSError(503, "TMS is temporarily unavailable; outcome may be uncertain. Retry with the same operation ID.")
    @staticmethod
    def unpack_page(result):
        if isinstance(result, list):
            return result, None
        for key in ("events", "data", "items", "ndrs", "results", "ndr_events"):
            value = result.get(key)
            if isinstance(value, list):
                return value, result.get("next_page", result.get("pagination", {}).get("next_page"))
            if isinstance(value, dict):
                nested, nxt = TMS.unpack_page(value)
                if nested:
                    return nested, result.get("next_page", nxt)
        if "awb" in result:
            return [result], None
        return [], None
    def nders(self, awb=None, page=1, status="open"):
        params = {"status":status,"page":page,"per_page":50}
        if awb:
            params["awb"] = awb
        return self.unpack_page(self.request("GET", "/v1/ndr", params=params))
    def get_ndr(self, awb):
        for status in ("open","closed"):
            events, _ = self.nders(awb=awb,status=status)
            matching = [e for e in events if str(e.get("awb")) == awb]
            if matching:
                event = dict(matching[0])
                event["_ndr_status"] = status
                return event
        raise TMSError(404, "No NDR found for this AWB")
    def shipment(self, awb):
        return self.request("GET", "/v1/shipments/"+awb)
    def serviceable(self, pin):
        try:
            d = self.request("GET", "/v1/pincodes/"+pin)
        except TMSError as exc:
            if exc.status in (400,404,422): return False
            raise
        d = d.get("data",d)
        return d.get("serviceable",d.get("is_serviceable",d.get("valid",False))) is True
    def write(self, awb, action, payload, operation):
        routes={"reattempt":"reattempt","address_update":"address","prepaid":"payment-mode","rto":"rto","opt_out":"opt-out"}
        return self.request("POST","/v1/shipments/"+awb+"/"+routes[action],data=payload,operation=operation)

class DemoTMS:
    """Offline synthetic simulation, never contacts the real sandbox."""
    def __init__(self, events):
        self.events = events
        self.writes = {}
        self.timeline = defaultdict(list)
    def serviceable(self, pin):
        return len(pin)==6 and pin.isdigit() and pin[0] in "123456789" and pin not in {"999999","111111","123456"}
    def write(self, awb, action, payload, operation):
        if operation not in self.writes:
            self.writes[operation] = {"action":action,"success":True}
            self.timeline[awb].append({"action":action,"payload":payload})
        return self.writes[operation]
    def get_ndr(self, awb):
        for e in self.events:
            if e["awb"]==awb: return e
        raise TMSError(404,"No demo shipment found")
    def shipment(self, awb):
        return {"timeline":self.timeline[awb]}
