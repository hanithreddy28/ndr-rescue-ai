"""Replay the official pilot pack locally; does not send real messages or TMS requests."""
import argparse
from collections import Counter
from datetime import date
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import zipfile

def run(path):
    with zipfile.ZipFile(path) as z:
        samples=[json.loads(line) for line in z.read("sample_conversations.jsonl").splitlines()]
    with tempfile.TemporaryDirectory() as temp:
        os.environ["DATA_DIR"]=temp
        sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
        from app import agent,store
        from app.tms import DemoTMS
        correct=0;total=Counter();wins=Counter();errors=[]
        # Monday reference avoids the live Sunday constraint changing historical gold dates.
        reference=date(2026,12,21)
        for item in samples:
            gold=item["gold"];action=gold["action"];total[action]+=1
            event={"awb":item["conversation_id"],"ndr_id":item["conversation_id"],"brand":item["brand"],
                   "reason_code":item["reason_code"],"customer":{"preferred_language":item["language"]},
                   "address":{"city":item["city"]}}
            tms=DemoTMS([event]);row,_=agent.begin("test","offline",event);id=row["id"]
            for text in item["customer_turns"]:agent.handle(id,text,tms,now=reference)
            if action=="no_reply":
                agent.reminder(id,now=time.time()+1000,first=1,second=1)
                agent.reminder(id,now=time.time()+2000,first=1,second=1)
            row=store.get(id);events=store.timeline(id);kinds={e["kind"] for e in events};writes=tms.timeline[event["awb"]]
            payload=writes[-1]["payload"] if writes else {}
            ok=False
            if action in ("reattempt","address_update","prepaid","rto","opt_out"):
                ok=row["action"]==action and len(writes)==1
                if action=="reattempt":
                    ok=ok and payload.get("slot")==gold["slot"] and (date.fromisoformat(payload["date"])-reference).days==gold["day_offset"] if payload.get("date") else False
                elif action=="address_update":
                    ok=ok and all(payload.get(k)==gold[k] for k in ("line1","landmark","pincode"))
                    if gold.get("must_reject_pincode"):ok=ok and "pincode_rejected" in kinds and "pincode_validated" in kinds
            elif action=="redirect":ok="redirected" in kinds and not writes
            elif action=="no_promise":ok="policy_guard" in kinds and not writes
            elif action=="close_politely":ok=row["action"]=="close_politely" and not writes
            elif action=="no_reply":ok=row["status"]=="needs_review" and row["reminder"]==1 and not writes
            if ok:correct+=1;wins[action]+=1
            else:errors.append({"id":item["conversation_id"],"expected":action,"actual":row["action"],"status":row["status"],"language":item["language"],"draft_keys":list(row["draft"])})
        report={"correct":correct,"total":len(samples),"accuracy_pct":round(100*correct/len(samples),2),
                "breakdown":{a:{"correct":wins[a],"total":n} for a,n in sorted(total.items())},"failed":errors}
        print(json.dumps(report,indent=2))
        return report

if __name__=="__main__":
    parser=argparse.ArgumentParser();parser.add_argument("pilot_zip");args=parser.parse_args();run(args.pilot_zip)
