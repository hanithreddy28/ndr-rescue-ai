import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import worker,{begin,handle,rowById,timeline,reminders,validDate,unseal} from "../dist/server/index.js";
class D1 {
 constructor(){this.sqlite=new DatabaseSync(":memory:");this.sqlite.exec(readFileSync("drizzle/0000_ledger.sql","utf8").replaceAll("--> statement-breakpoint",""))}
 prepare(sql){const d=this.sqlite;return{bind(...args){return{
  async first(){return d.prepare(sql).get(...args)||null},
  async all(){return {results:d.prepare(sql).all(...args)}},
  async run(){const r=d.prepare(sql).run(...args);return {meta:{changes:Number(r.changes)}}}
 }}}}
 async batch(statements){this.sqlite.exec("BEGIN");try{const res=[];for(const s of statements)res.push(await s.run());this.sqlite.exec("COMMIT");return res}catch(e){this.sqlite.exec("ROLLBACK");throw e}}
}
const env={DB:new D1(),STORE_SECRET:"test-only-not-a-production-key",ENABLE_EVAL:"true"};
const req=(path,body,cookie="")=>new Request("https://local.test"+path,{method:body===undefined?"GET":"POST",headers:{"Content-Type":"application/json",Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
const ctx={waitUntil(p){p.catch(()=>{})}};
let r=await worker.fetch(req("/"),env,ctx);assert.equal(r.status,200);assert.match(await r.text(),/NDR Rescue/);const cookie=r.headers.get("Set-Cookie").split(";")[0];
r=await worker.fetch(req("/api/ops/conversations",undefined,cookie),env,ctx);assert.equal(r.status,200);let list=await r.json();assert.equal(list.conversations.length,6);
const row=list.conversations.find(x=>x.reason==="CUSTOMER_NOT_REACHABLE");assert.equal(row.status,"waiting");
await handle(env,row.id,"Please deliver tomorrow morning","2026-12-21");await handle(env,row.id,"Yes, correct","2026-12-21");await handle(env,row.id,"Yes, correct","2026-12-21");
assert.equal((await rowById(env,row.id)).status,"resolved");assert.equal(env.DB.sqlite.prepare("SELECT count(*) n FROM operations WHERE conversation=?").get(row.id).n,1);
const second=await worker.fetch(req("/api/ops/conversations",undefined,"ndr_demo=12345678-1234-1234-1234-123456789012"),env,ctx);
assert.equal((await second.json()).metrics.resolved,0);
assert.equal(validDate("2026-12-27","2026-12-26"),false);
console.log("Dashboard, demo isolation, confirmation, and duplicate checks passed.");
// Exercise the exact HTTP evaluator endpoints against a mocked sandbox.
const liveEvent={awb:"TEST-AWB",ndr_id:"NDR-TEST",reason_code:"CUSTOMER_REFUSED",brand:"Test",customer:{preferred_language:"en"},address:{city:"Mumbai"}};
let writes=0;const keys=[];
env.TEST_FETCH=async(url,opts)=>{if(url.includes("/v1/ndr?"))return new Response(JSON.stringify({events:[liveEvent],next_page:null}));
 if(url.endsWith("/rto")){writes++;keys.push(opts.headers["Idempotency-Key"]);if(writes===1)throw Error("simulated lost response");return new Response(JSON.stringify({success:true}))}
 return new Response("{}",{status:200})};
r=await worker.fetch(req("/api/eval/conversations",{awb:"TEST-AWB",tms_api_key:"synthetic-key"}),env,ctx);
assert.equal(r.status,200);let ev=await r.json();assert.ok(ev.conversation_id);assert.ok(ev.messages.length);
r=await worker.fetch(req("/api/eval/conversations/"+ev.conversation_id+"/messages",{text:"I never ordered this. Cancel it."}),env,ctx);assert.equal(r.status,200);assert.equal(writes,0);
r=await worker.fetch(req("/api/eval/conversations/"+ev.conversation_id+"/messages",{text:"Yes, correct"}),env,ctx);assert.equal(r.status,200);assert.equal(writes,2);assert.equal(keys[0],keys[1]);assert.equal((await rowById(env,ev.conversation_id)).status,"resolved");
r=await worker.fetch(req("/api/chat/"+ev.conversation_id),env,ctx);assert.equal(r.status,404);
console.log("Exact evaluator routes, real-adapter contract, lost response retry, and data separation passed.");
if(process.argv[2]){
 const samples=readFileSync(process.argv[2],"utf8").trim().split("\n").map(JSON.parse);let correct=0;const failed=[];
 for(const item of samples){
  const {row}=await begin(env,"demo:replay","test-replay",{awb:item.conversation_id,ndr_id:item.conversation_id,brand:item.brand,reason_code:item.reason_code,customer:{preferred_language:item.language},address:{city:item.city}});
  for(const txt of item.customer_turns)await handle(env,row.id,txt,"2026-12-21");
  if(item.gold.action==="no_reply"){
   env.DB.sqlite.prepare("UPDATE conversations SET updated=? WHERE id=?").run(1,row.id);await reminders(env,"demo:replay");
   env.DB.sqlite.prepare("UPDATE conversations SET updated=? WHERE id=?").run(1,row.id);await reminders(env,"demo:replay");
  }
  const result=await rowById(env,row.id),kinds=(await timeline(env,row.id)).map(x=>x.kind),gold=item.gold;
  const op=env.DB.sqlite.prepare("SELECT status,action,payload FROM operations WHERE conversation=?").all(row.id);
  let ok;
  if(["address_update","reattempt","prepaid","rto","opt_out"].includes(gold.action))ok=result.action===gold.action&&op.length===1&&op[0].status==="succeeded";
  else if(gold.action==="close_politely")ok=result.action==="close_politely"&&op.length===0;
  else if(gold.action==="no_reply")ok=result.status==="needs_review"&&result.reminder===1&&op.length===0;
  else if(gold.action==="redirect")ok=kinds.includes("redirected")&&op.length===0;
  else if(gold.action==="no_promise")ok=kinds.includes("policy_guard")&&op.length===0;
  if(ok&&["address_update","reattempt"].includes(gold.action)){
   const payload=JSON.parse(await unseal(env,op[0].payload));
   if(gold.action==="address_update")ok=["line1","landmark","pincode"].every(k=>payload[k]===gold[k]);
   else ok=payload.slot===gold.slot&&(new Date(payload.date)-new Date("2026-12-21"))/86400000===gold.day_offset;
  }
  if(gold.must_reject_pincode)ok=ok&&kinds.includes("pincode_rejected");
  if(ok)correct++;else failed.push({id:item.conversation_id,action:gold.action,result:result.action,status:result.status});
 }
 console.log(JSON.stringify({correct,total:samples.length,failed}));
 assert.equal(correct,samples.length);
}
