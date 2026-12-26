"""FastAPI entry point. Run with uvicorn app.main:app --workers 1."""
import asyncio
import hmac
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from statistics import median
from fastapi import FastAPI, HTTPException, Header, Depends
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from . import agent, store
from .tms import TMS, DemoTMS, TMSError

ROOT=Path(__file__).resolve().parent.parent
LIVE_KEY=os.getenv("TMS_API_KEY","")
OPS_TOKEN=os.getenv("OPS_TOKEN","")
EVAL_ENABLED=os.getenv("ENABLE_EVAL","false").lower() in ("1","true","yes")
DEMO=not bool(LIVE_KEY)
SCOPE="demo" if DEMO else "ops"
REASONS=[
("WAKEFIT","CUSTOMER_NOT_REACHABLE","en","Mumbai"),
("boAt","ADDRESS_ISSUE","hinglish","Delhi"),
("Bewakoof","CUSTOMER_REFUSED","hi","Lucknow"),
("Snitch","COD_NOT_READY","ta","Chennai"),
("Lenskart","FUTURE_DELIVERY_REQUESTED","en","Bengaluru"),
("The Souled Store","ADDRESS_ISSUE","en","Hyderabad")]
demo_events=[{"awb":f"DLV-DEMO-{i+1001}","ndr_id":f"NDR-DEMO-{i+1}","brand":b,"reason_code":r,
              "customer":{"preferred_language":l},"address":{"city":c}} for i,(b,r,l,c) in enumerate(REASONS)]
demo_tms=DemoTMS(demo_events)
poll_state={"running":False,"last_sync":None,"error":None,"imported":0}
poll_guard=__import__("threading").Lock()

def client(row):
    if row["scope"]=="demo":return demo_tms
    return TMS(store.unseal(row["encrypted_key"]))

def require_ops(x_ops_token:str|None=Header(default=None)):
    if not DEMO and not OPS_TOKEN:raise HTTPException(503,"Set OPS_TOKEN before using the live operations console.")
    if OPS_TOKEN and not hmac.compare_digest(x_ops_token or "",OPS_TOKEN):raise HTTPException(401,"Operations access token required.")

def valid_awb(awb):
    if not re.fullmatch(r"[A-Za-z0-9_-]{2,100}",awb):raise HTTPException(422,"Invalid AWB format")
    return awb

def start(awb,key,scope):
    valid_awb(awb)
    tms=demo_tms if scope=="demo" else TMS(key)
    try:event=tms.get_ndr(awb)
    except TMSError as e:raise HTTPException(404 if e.status==404 else 502,str(e)) from None
    return agent.begin(scope,key,event)

def eval_guard():
    if not EVAL_ENABLED:raise HTTPException(404,"Evaluation endpoints disabled")

def get_row(id,scope=None):
    row=store.get(id)
    if not row or (scope and row["scope"]!=scope):raise HTTPException(404,"Conversation not found")
    return row

def poll():
    if DEMO:return {"imported":0,"demo":True}
    if not poll_guard.acquire(blocking=False):return {"running":True}
    poll_state.update(running=True,error=None)
    try:
        tms=TMS(LIVE_KEY)
        page=1; imported=0; visited=set()
        while page is not None and page not in visited:
            visited.add(page)
            events,next_page=tms.nders(page=page)
            for e in events:
                if not e.get("awb"):continue
                row,replies=agent.begin("ops",LIVE_KEY,e)
                if replies and len(store.transcript(row["id"]))==1:imported+=1
            page=next_page
        poll_state.update(last_sync=time.time(),imported=imported)
        return dict(poll_state)
    except TMSError as e:
        poll_state["error"]=str(e)
        return dict(poll_state)
    finally:
        poll_state["running"]=False;poll_guard.release()

def run_reminders():
    for id in store.waiting():
        try:agent.reminder(id,first=float(os.getenv("REMINDER_AFTER_SECONDS","600")),second=float(os.getenv("HANDOFF_AFTER_SECONDS","600")))
        except Exception:store.event(id,"scheduler_error","Reminder not sent; investigate")
    # Persisted opt-outs that failed to sync are retried without contacting the customer.
    for id in store.pending_optouts():
        with store.lock_for(id):
            row=store.get(id)
            if not row or row["phase"]!="pending":continue
            token=store.operation(id,"opt_out",{})
            store.update(id)
            try:
                client(row).write(row["awb"],"opt_out",{},token)
                store.finish_operation(token,"succeeded")
                store.update(id,phase="done",draft={})
                store.event(id,"write_succeeded","opt_out")
            except TMSError:
                store.event(id,"opt_out_sync_pending","Retry scheduled")

async def scheduler():
    while True:
        await asyncio.to_thread(run_reminders)
        await asyncio.sleep(10)

async def poll_loop():
    while True:
        await asyncio.to_thread(poll)
        await asyncio.sleep(int(os.getenv("POLL_INTERVAL_SECONDS","120")))

@asynccontextmanager
async def lifespan(app):
    if DEMO:
        for e in demo_events:agent.begin("demo","demo",e)
    tasks=[asyncio.create_task(scheduler())]
    if not DEMO and os.getenv("AUTO_POLL","true").lower()!="false":tasks.append(asyncio.create_task(poll_loop()))
    yield
    for task in tasks:task.cancel()

app=FastAPI(title="NDR Rescue",version="1.0",lifespan=lifespan)
app.mount("/static",StaticFiles(directory=ROOT/"static"),name="static")

@app.get("/",include_in_schema=False)
def home():return FileResponse(ROOT/"static/index.html")
@app.get("/chat/{id}",include_in_schema=False)
def chat_page(id:str):return FileResponse(ROOT/"static/chat.html")
@app.get("/health")
def health():return {"status":"ok","mode":"demo" if DEMO else "live","evaluation":EVAL_ENABLED}

class StartEval(BaseModel):
    awb:str=Field(min_length=2,max_length=100)
    tms_api_key:str=Field(min_length=1,max_length=512)
class Message(BaseModel):
    text:str=Field(min_length=1,max_length=2500)
class StartOps(BaseModel):
    awb:str
class Takeover(BaseModel):
    active:bool=True

@app.post("/api/eval/conversations",dependencies=[Depends(eval_guard)])
def eval_start(body:StartEval):
    row,replies=start(body.awb,body.tms_api_key,"eval")
    return {"conversation_id":row["id"],"messages":[{"text":m} for m in replies]}
@app.post("/api/eval/conversations/{id}/messages",dependencies=[Depends(eval_guard)])
def eval_message(id:str,body:Message):
    row=get_row(id,"eval")
    replies=agent.handle(id,body.text,client(row))
    return {"messages":[{"text":m} for m in replies]}

@app.get("/api/config")
def config():return {"mode":"demo" if DEMO else "live","ops_auth":bool(OPS_TOKEN) or not DEMO,"eval_enabled":EVAL_ENABLED}
@app.get("/api/ops/conversations",dependencies=[Depends(require_ops)])
def ops_list():
    rows=store.conversations(SCOPE)
    contacted=[r for r in rows if r["status"]!="closed"]
    resolved=[r for r in contacted if r["status"] in ("resolved","opted_out")]
    rescued=[r for r in resolved if r["action"] in ("reattempt","address_update","prepaid")]
    durations=[max(0,r["resolved"]-r["created"])/60 for r in resolved if r["resolved"]]
    return {"conversations":rows,"metrics":{
        "contacted":len(contacted),"resolved":len(resolved),"rescued":len(rescued),
        "rescued_pct":round(100*len(rescued)/len(contacted),1) if contacted else 0,
        "median_minutes":round(median(durations),1) if durations else None,
        "needs_review":sum(r["status"]=="needs_review" for r in rows),
        "estimated_ai_cost_inr":0,"cost_per_rescue_inr":0 if rescued else None},
        "poll":poll_state}

@app.get("/api/ops/conversations/{id}",dependencies=[Depends(require_ops)])
def ops_detail(id:str):
    r=get_row(id,SCOPE)
    public={k:r[k] for k in ("id","awb","brand","reason","lang","status","action","takeover","created","updated","resolved","phase")}
    return {"conversation":public,"messages":store.transcript(id),"timeline":store.timeline(id)}

@app.post("/api/ops/start",dependencies=[Depends(require_ops)])
def ops_start(body:StartOps):
    row,replies=start(body.awb,"demo" if DEMO else LIVE_KEY,SCOPE)
    return {"conversation_id":row["id"],"messages":[{"text":x} for x in replies]}

@app.post("/api/ops/sync",dependencies=[Depends(require_ops)])
async def ops_sync():
    if DEMO:return {"demo":True}
    asyncio.create_task(asyncio.to_thread(poll))
    return {"running":True}

@app.post("/api/ops/conversations/{id}/takeover",dependencies=[Depends(require_ops)])
def ops_takeover(id:str,body:Takeover):
    with store.lock_for(id):
        r=get_row(id,SCOPE)
        if r["status"] in ("opted_out","resolved","closed"):raise HTTPException(409,"Conversation is closed.")
        if r["phase"]=="pending":raise HTTPException(409,"Write outcome uncertain; use Retry verified operation.")
        store.update(id,takeover=int(body.active),status="human" if body.active else "waiting")
        store.event(id,"takeover" if body.active else "returned_to_agent","Operator action")
        return {"takeover":body.active}
@app.post("/api/ops/conversations/{id}/message",dependencies=[Depends(require_ops)])
def ops_message(id:str,body:Message):
    with store.lock_for(id):
        r=get_row(id,SCOPE)
        if r["status"]!="human" or not r["takeover"]:raise HTTPException(409,"Take over the conversation first.")
        if agent.forbidden_offer(agent.norm(body.text)):raise HTTPException(422,"Do not discuss discounts, refunds or free delivery in an operator message.")
        # Human operators have a restricted free-text channel. Persist no raw personal details.
        safe=agent.mask(body.text)
        if re.search(r"\b(?:address|pincode|landmark|flat|house|phone|otp)\b",safe,re.I):raise HTTPException(422,"Do not enter personal details in operator messages.")
        store.message(id,"operator",safe)
        store.event(id,"operator_message","Operator replied")
        return {"messages":[{"text":safe}]}
@app.post("/api/ops/conversations/{id}/retry",dependencies=[Depends(require_ops)])
def ops_retry(id:str):
    with store.lock_for(id):
        r=get_row(id,SCOPE)
        d=r["draft"]
        if r["phase"]!="pending" or not d.get("action"):raise HTTPException(409,"No uncertain operation to retry.")
        action=d["action"];payload={k:v for k,v in d.items() if k!="action"}
        # Never send a second opt-out confirmation when syncing.
        if action=="opt_out":
            token=store.operation(id,action,payload)
            try:client(r).write(r["awb"],action,payload,token);store.finish_operation(token,"succeeded");store.update(id,phase="done",draft={});store.event(id,"write_succeeded","opt_out")
            except TMSError:raise HTTPException(503,"Still unavailable") from None
            return {"messages":[]}
        return {"messages":[{"text":m} for m in agent.commit(r,client(r),action,payload)]}

# Chat links are unguessable capability URLs. No key, phone, address or eval data is returned.
@app.get("/api/chat/{id}")
def chat_info(id:str):
    row=get_row(id,SCOPE)
    return {"id":id,"brand":row["brand"],"awb":row["awb"],"status":row["status"],"language":row["lang"],"messages":store.transcript(id)}
@app.post("/api/chat/{id}/messages")
def chat_message(id:str,body:Message):
    row=get_row(id,SCOPE)
    return {"messages":[{"text":m} for m in agent.handle(id,body.text,client(row))]}

@app.post("/api/ops/demo-reset",dependencies=[Depends(require_ops)])
def demo_reset():
    if not DEMO:raise HTTPException(403,"Only available for offline demo")
    # This only resets the synthetic demo namespace.
    with store.db() as c:
        ids=[r["id"] for r in c.execute("SELECT id FROM conversations WHERE scope='demo'")]
        for id in ids:
            for table in ("messages","events","operations"):
                c.execute("DELETE FROM "+table+" WHERE conversation=?",(id,))
        c.execute("DELETE FROM conversations WHERE scope='demo'")
        c.execute("DELETE FROM optouts WHERE tenant=?",(store.digest("demo"),))
    demo_tms.writes.clear();demo_tms.timeline.clear()
    for e in demo_events:agent.begin("demo","demo",e)
    return {"ok":True}
