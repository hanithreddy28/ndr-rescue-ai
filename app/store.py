"""Small transactional persistence layer. Keys encrypted at rest; no PII in transcripts."""
import os
import sqlite3
import json
import time
import hashlib
import secrets
import threading
from pathlib import Path
from cryptography.fernet import Fernet

DATA=Path(os.getenv("DATA_DIR",".data"))
DATA.mkdir(parents=True,exist_ok=True)
SECRET=DATA/"secret.key"
if not SECRET.exists():
    try:
        fd=os.open(SECRET,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        with os.fdopen(fd,"wb") as fh: fh.write(Fernet.generate_key())
    except FileExistsError: pass
cipher=Fernet(os.environ.get("STORE_KEY", "").encode() or SECRET.read_bytes())
def seal(value):
    return cipher.encrypt(value.encode()).decode()
def unseal(value):
    return cipher.decrypt(value.encode()).decode()
def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def db():
    c=sqlite3.connect(DATA/"rescue.sqlite3", timeout=15)
    c.row_factory=sqlite3.Row
    return c

def init():
    with db() as c:
        c.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS conversations(
            id TEXT PRIMARY KEY, scope TEXT NOT NULL, tenant TEXT NOT NULL, ndr TEXT NOT NULL,
            awb TEXT NOT NULL, brand TEXT NOT NULL, reason TEXT NOT NULL, lang TEXT NOT NULL,
            city TEXT NOT NULL, customer_hash TEXT, encrypted_key TEXT, status TEXT NOT NULL,
            draft TEXT NOT NULL DEFAULT '{}', phase TEXT NOT NULL DEFAULT 'collect',
            action TEXT, created REAL NOT NULL, updated REAL NOT NULL, resolved REAL,
            reminder INTEGER NOT NULL DEFAULT 0, replies INTEGER NOT NULL DEFAULT 0,
            takeover INTEGER NOT NULL DEFAULT 0, UNIQUE(scope,tenant,ndr));
        CREATE TABLE IF NOT EXISTS messages(
            seq INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT, role TEXT, text TEXT, at REAL);
        CREATE TABLE IF NOT EXISTS events(
            seq INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT, kind TEXT, detail TEXT, at REAL);
        CREATE TABLE IF NOT EXISTS operations(
            id TEXT PRIMARY KEY, conversation TEXT, action TEXT, payload TEXT, status TEXT, at REAL);
        CREATE TABLE IF NOT EXISTS optouts(tenant TEXT, customer_hash TEXT, PRIMARY KEY(tenant,customer_hash));
        """)
init()

_lock=threading.Lock()
_locks={}
def lock_for(id):
    with _lock:
        return _locks.setdefault(id,threading.RLock())
def get(id):
    with db() as c:
        r=c.execute("SELECT * FROM conversations WHERE id=?",(id,)).fetchone()
    if not r:return None
    d=dict(r)
    d["draft"]=json.loads(unseal(d["draft"])) if d["draft"]!="{}" else {}
    return d
def find(scope, tenant, ndr):
    with db() as c:
        r=c.execute("SELECT id FROM conversations WHERE scope=? AND tenant=? AND ndr=?",(scope,tenant,ndr)).fetchone()
    return get(r["id"]) if r else None
def create(scope,key,event,lang):
    tenant=digest(key); ndr=str(event.get("ndr_id") or event["awb"])
    customer=event.get("customer") or {}
    phone=str(customer.get("phone") or "")
    # Keyed hash blocks dictionary attacks on phone numbers.
    import hmac
    customer_hash=hmac.new(SECRET.read_bytes(),phone.encode(),hashlib.sha256).hexdigest() if phone else digest(event["awb"])
    id=secrets.token_urlsafe(18); now=time.time()
    with db() as c:
        opted=c.execute("SELECT 1 FROM optouts WHERE tenant=? AND customer_hash=?",(tenant,customer_hash)).fetchone()
        closed=event.get("_ndr_status")=="closed"
        status="opted_out" if opted else "closed" if closed else "waiting"
        c.execute("INSERT OR IGNORE INTO conversations(id,scope,tenant,ndr,awb,brand,reason,lang,city,customer_hash,encrypted_key,status,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          (id,scope,tenant,ndr,event["awb"],event.get("brand","Unknown"),event.get("reason_code","CUSTOMER_NOT_REACHABLE"),lang,(event.get("address") or {}).get("city",""),customer_hash,seal(key),status,now,now))
    row=find(scope,tenant,ndr)
    return row,row["id"]==id
def update(id, **fields):
    allowed={"draft","phase","status","lang","action","resolved","reminder","replies","takeover","updated"}
    assert set(fields)<=allowed
    fields["updated"]=fields.get("updated",time.time())
    if "draft" in fields:fields["draft"]=seal(json.dumps(fields["draft"],ensure_ascii=False))
    with db() as c:c.execute("UPDATE conversations SET "+",".join(k+"=?" for k in fields)+" WHERE id=?",(*fields.values(),id))
def message(id,role,text):
    with db() as c:c.execute("INSERT INTO messages(conversation,role,text,at) VALUES(?,?,?,?)",(id,role,text,time.time()))
def event(id,kind,detail=""):
    with db() as c:c.execute("INSERT INTO events(conversation,kind,detail,at) VALUES(?,?,?,?)",(id,kind,detail,time.time()))
def transcript(id):
    with db() as c:return [dict(row) for row in c.execute("SELECT role,text,at FROM messages WHERE conversation=? ORDER BY seq",(id,))]
def timeline(id):
    with db() as c:return [dict(row) for row in c.execute("SELECT kind,detail,at FROM events WHERE conversation=? ORDER BY seq",(id,))]
def operation(id,action,payload):
    token=digest(id+action+json.dumps(payload,sort_keys=True,ensure_ascii=False))
    with db() as c:c.execute("INSERT OR IGNORE INTO operations VALUES(?,?,?,?,?,?)",(token,id,action,seal(json.dumps(payload,ensure_ascii=False)),"pending",time.time()))
    return token
def operation_status(token):
    with db() as c:return c.execute("SELECT status FROM operations WHERE id=?",(token,)).fetchone()[0]
def pending_operations(id):
    with db() as c:return [dict(x) for x in c.execute("SELECT id,action,status FROM operations WHERE conversation=? AND status IN ('pending','uncertain')",(id,))]
def finish_operation(token,status):
    with db() as c:c.execute("UPDATE operations SET status=? WHERE id=?",(status,token))
def optout(row):
    with db() as c:
        c.execute("INSERT OR IGNORE INTO optouts VALUES(?,?)",(row["tenant"],row["customer_hash"]))
        c.execute("UPDATE conversations SET status='opted_out', resolved=?, action='opt_out', phase='done' WHERE tenant=? AND customer_hash=? AND id!=?",(time.time(),row["tenant"],row["customer_hash"],row["id"]))
def conversations(scope):
    with db() as c:
        return [dict(r) for r in c.execute("SELECT id,awb,brand,reason,lang,status,action,created,updated,resolved,reminder,replies,takeover FROM conversations WHERE scope=? ORDER BY updated DESC",(scope,))]
def waiting():
    with db() as c:return [r["id"] for r in c.execute("SELECT id FROM conversations WHERE status='waiting' AND takeover=0")]

def pending_optouts():
    with db() as c:
        return [r["id"] for r in c.execute("SELECT id FROM conversations WHERE status='opted_out' AND phase='pending' AND updated<?",(time.time()-120,))]
