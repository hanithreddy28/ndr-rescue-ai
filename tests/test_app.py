"""Regression tests for the dialogue, API contract and unreliable API boundary."""
import datetime
import os
import tempfile
import unittest
from unittest.mock import patch
import time
import httpx

TEMP=tempfile.TemporaryDirectory()
os.environ["DATA_DIR"]=TEMP.name
os.environ["ENABLE_EVAL"]="true"
os.environ.pop("TMS_API_KEY",None)
os.environ.pop("OPS_TOKEN",None)
from app import agent,store
from app.tms import TMS, DemoTMS, TMSError, RateLimiter
from app.main import app
from fastapi.testclient import TestClient

REF=datetime.date(2026,12,21)
def event(reason="CUSTOMER_NOT_REACHABLE", lang="en", awb=None, phone=""):
    import uuid
    awb=awb or "TEST-"+uuid.uuid4().hex[:10]
    return {"awb":awb,"ndr_id":"NDR-"+awb,"reason_code":reason,"brand":"Test Brand",
            "customer":{"preferred_language":lang,"phone":phone},"address":{"city":"Test City"}}
def conversation(reason="CUSTOMER_NOT_REACHABLE",lang="en",key="test",phone=""):
    e=event(reason,lang,phone=phone)
    row,_=agent.begin("unit",key,e)
    return e,row,DemoTMS([e])
def send(row,tms,text):return agent.handle(row["id"],text,tms,now=REF)

class AgentTests(unittest.TestCase):
    def test_reschedule_requires_confirmation_and_deduplicates(self):
        e,row,tms=conversation()
        send(row,tms,"Please deliver tomorrow morning")
        self.assertEqual(len(tms.writes),0)
        send(row,tms,"Yes, correct")
        send(row,tms,"Yes, correct")
        self.assertEqual(len(tms.writes),1)
        self.assertEqual(tms.timeline[e["awb"]][0]["payload"]["date"],"2026-12-22")
    def test_sunday_and_outside_window_rejected(self):
        e,row,tms=conversation()
        self.assertIn("Sunday",send(row,tms,"Sunday morning")[0])
        self.assertIn("Sunday",send(row,tms,"next week")[0])
        self.assertEqual(len(tms.writes),0)
    def test_address_validate_confirm_and_redact(self):
        e,row,tms=conversation("ADDRESS_ISSUE")
        send(row,tms,"Flat 22, Example Street, near Lake, pincode 999999")
        self.assertEqual(len(tms.writes),0)
        send(row,tms,"Correct pincode is 560038")
        send(row,tms,"Yes")
        self.assertEqual(tms.timeline[e["awb"]][0]["payload"]["line1"],"Flat 22, Example Street")
        self.assertNotIn("Example Street",str(store.transcript(row["id"])))
    def test_stop_blocks_future_and_related_chat(self):
        e,row,tms=conversation(phone="9000000011",key="stop-test")
        self.assertEqual(len(send(row,tms,"STOP")),1)
        self.assertEqual(send(row,tms,"Yes"),[])
        self.assertEqual(len(tms.writes),1)
        e2=event(phone="9000000011")
        row2,replies=agent.begin("unit","stop-test",e2)
        self.assertEqual(row2["status"],"opted_out")
        self.assertEqual(replies,[])
    def test_no_promise_and_abuse(self):
        e,row,tms=conversation()
        self.assertIn("can't authorise",send(row,tms,"Give me a discount")[0])
        send(row,tms,"You are useless idiots")
        self.assertEqual(len(tms.writes),0)
        self.assertEqual(store.get(row["id"])["status"],"needs_review")
    def test_one_reminder(self):
        e,row,tms=conversation()
        deadline=time.time()+100
        self.assertTrue(agent.reminder(row["id"],deadline,1,1))
        self.assertFalse(agent.reminder(row["id"],deadline+2,1,1))
        self.assertFalse(agent.reminder(row["id"],deadline+4,1,1))
        self.assertEqual(store.get(row["id"])["status"],"needs_review")
    def test_tamil_payment(self):
        e,row,tms=conversation("COD_NOT_READY","ta")
        send(row,tms,"பணம் இல்லை. ஆன்லைனில் செலுத்தலாமா?")
        send(row,tms,"ஆம், சரி")
        self.assertEqual(store.get(row["id"])["action"],"prepaid")
    def test_uncertain_write_retains_operation_key(self):
        e,row,tms=conversation()
        send(row,tms,"Deliver tomorrow evening")
        class Flaky:
            keys=[]
            def write(self,awb,action,payload,operation):
                self.keys.append(operation)
                if len(self.keys)==1:raise TMSError(503,"Lost response")
                return {"ok":True}
        flaky=Flaky()
        self.assertIn("couldn't verify",send(row,flaky,"Yes")[0])
        self.assertEqual(store.get(row["id"])["status"],"needs_review")
        send(row,flaky,"retry")
        self.assertEqual(flaky.keys[0],flaky.keys[1])
        self.assertEqual(store.get(row["id"])["status"],"resolved")

class TMSBoundaryTests(unittest.TestCase):
    def test_lost_response_reuses_idempotency_key(self):
        keys=[]
        def server(request):
            keys.append(request.headers["Idempotency-Key"])
            if len(keys)==1:raise httpx.ReadTimeout("simulated lost response",request=request)
            return httpx.Response(200,json={"status":"scheduled"})
        tms=TMS("unit-key",base="https://example.test",transport=httpx.MockTransport(server))
        with patch("app.tms.time.sleep"):
            self.assertEqual(tms.write("AWB","reattempt",{"date":"2026-12-22","slot":"morning"},"stable-123")["status"],"scheduled")
        self.assertEqual(keys,["stable-123","stable-123"])
    def test_retries_5xx_and_429(self):
        requests=[]
        def server(request):
            requests.append(request)
            if len(requests)==1:return httpx.Response(500)
            if len(requests)==2:return httpx.Response(429,headers={"Retry-After":"1"})
            return httpx.Response(200,json={"events":[{"awb":"A"}],"next_page":2})
        tms=TMS("read-key",base="https://example.test",transport=httpx.MockTransport(server))
        with patch("app.tms.time.sleep"):
            items,page=tms.nders()
        self.assertEqual(page,2);self.assertEqual(items,[{"awb":"A"}]);self.assertEqual(len(requests),3)
    def test_limiter_per_key(self):
        limit=RateLimiter(limit=2,window=.035)
        tick=time.monotonic()
        limit.wait("a");limit.wait("a");limit.wait("b");limit.wait("a")
        self.assertGreaterEqual(time.monotonic()-tick,.035)

class EndpointTests(unittest.TestCase):
    def test_exact_eval_contract_with_mocked_sandbox(self):
        e=event()
        fake=DemoTMS([e])
        with TestClient(app) as c, patch("app.main.TMS",return_value=fake):
            r=c.post("/api/eval/conversations",json={"awb":e["awb"],"tms_api_key":"isolated-eval-key"})
            self.assertEqual(r.status_code,200)
            self.assertEqual(set(r.json()),{"conversation_id","messages"})
            id=r.json()["conversation_id"]
            r=c.post(f"/api/eval/conversations/{id}/messages",json={"text":"Please return it"})
            self.assertEqual(r.status_code,200)
            r=c.post(f"/api/eval/conversations/{id}/messages",json={"text":"Yes, correct"})
            self.assertEqual(set(r.json()),{"messages"})
            self.assertEqual(len(fake.writes),1)
            self.assertEqual(c.get(f"/api/chat/{id}").status_code,404)
    def test_demo_dashboard_and_takeover(self):
        with TestClient(app) as c:
            r=c.get("/api/ops/conversations")
            self.assertEqual(r.status_code,200)
            self.assertGreaterEqual(len(r.json()["conversations"]),6)
            row=next(x for x in r.json()["conversations"] if x["status"]=="waiting")
            id=row["id"]
            self.assertEqual(c.get("/").status_code,200)
            self.assertEqual(c.get(f"/chat/{id}").status_code,200)
            self.assertEqual(c.post(f"/api/ops/conversations/{id}/takeover",json={"active":True}).status_code,200)
            self.assertEqual(c.post(f"/api/chat/{id}/messages",json={"text":"Can you help?"}).json(),{"messages":[]})
            self.assertEqual(c.post(f"/api/ops/conversations/{id}/message",json={"text":"I can help with your delivery."}).status_code,200)
            self.assertEqual(c.post(f"/api/ops/conversations/{id}/takeover",json={"active":False}).status_code,200)

if __name__=="__main__":unittest.main()
