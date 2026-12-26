"use strict";
const $=id=>document.getElementById(id);
const names={CUSTOMER_NOT_REACHABLE:"Unreachable",ADDRESS_ISSUE:"Address issue",CUSTOMER_REFUSED:"Refused",COD_NOT_READY:"Cash unavailable",FUTURE_DELIVERY_REQUESTED:"Future delivery"};
const langs={en:"English",hi:"Hindi",hinglish:"Hinglish",ta:"Tamil"};
const statusLabels={waiting:["Waiting","warn"],writing:["Saving","blue"],resolved:["Resolved","good"],needs_review:["Needs review","bad"],human:["Human assigned","blue"],opted_out:["Opted out","neutral"],closed:["Closed","neutral"]};
const events={ndr_received:"NDR received",contacted:"Customer contacted",confirmation_requested:"Confirmation requested",pincode_validated:"Pincode validated",pincode_rejected:"Pincode rejected",date_rejected:"Date rejected",write_attempted:"TMS write requested",write_succeeded:"TMS update confirmed",write_not_verified:"Write outcome uncertain",reminder_sent:"Reminder sent",handoff:"Handed to operations",takeover:"Human takeover",returned_to_agent:"Returned to agent",policy_guard:"Policy guard triggered",operator_message:"Operator replied",redirected:"Conversation redirected"};
let state={mode:"demo",token:sessionStorage.getItem("ops-token")||"",rows:[],selected:null,tab:"conversation",busy:false};
function node(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}
function showError(message){$("error").textContent=message;$("error").classList.toggle("hidden",!message);}
async function api(path,options={}){
 const response=await fetch(path,{...options,headers:{"Content-Type":"application/json","X-Ops-Token":state.token,...(options.headers||{})}});
 const data=await response.json();if(!response.ok){const err=new Error(typeof data.detail==="string"?data.detail:"Request failed");err.status=response.status;throw err}return data;
}
function badge(status){const [label,style]=statusLabels[status]||[status,"neutral"];return node("span","pill "+style,label);}
function time(ts){return new Date(ts*1000).toLocaleString([], {hour:"2-digit",minute:"2-digit",day:"numeric",month:"short"});}
function renderRows(){
 const query=$("search").value.trim().toLowerCase(),status=$("status").value,reason=$("reason").value;
 const rows=state.rows.filter(r=>(!query||(r.awb+" "+r.brand).toLowerCase().includes(query))&&(!status||r.status===status)&&(!reason||r.reason===reason));
 $("rows").replaceChildren();$("count").textContent=rows.length;$("empty").classList.toggle("hidden",rows.length!==0);
 rows.forEach(r=>{
  const tr=node("tr",r.id===state.selected?"active":"");tr.dataset.id=r.id;tr.tabIndex=0;tr.setAttribute("aria-label","Open "+r.awb);
  let td=node("td");td.append(node("strong","",r.awb),node("small","",r.brand));tr.append(td,node("td","",names[r.reason]||r.reason),node("td","",langs[r.lang]||r.lang));td=node("td");td.append(badge(r.status));tr.append(td);
  tr.addEventListener("click",()=>select(r.id));tr.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();select(r.id)}});$("rows").append(tr);
 });
}
async function refresh(updateDetail=true){
 try{
  const data=await api("/api/ops/conversations");
  $("auth").classList.add("hidden");showError(data.poll.error||"");
  state.rows=data.conversations;const m=data.metrics;
  $("contacted").textContent=m.contacted;$("resolved").textContent=m.resolved;$("rescued").textContent=m.rescued_pct+"%";$("rescued-detail").textContent=m.rescued+" rescued of "+m.contacted+" contacted";$("median").textContent=m.median_minutes===null?"—":m.median_minutes+" min";
  $("review").textContent=m.needs_review+" need attention · "+state.rows.length+" total";
  $("sync-label").textContent=data.poll.running?"Syncing TMS…":data.poll.last_sync?"Synced "+time(data.poll.last_sync):state.mode==="demo"?"Demo workspace ready":"Live console";
  renderRows();
  if(updateDetail&&state.selected&&!state.busy&&document.activeElement?.id!=="operator-input"){await detail(state.selected);}
 }catch(e){if(e.status===401){$("auth").classList.remove("hidden");showError("");}else{showError(e.message);}}
}
async function select(id){state.selected=id;state.tab="conversation";renderRows();await detail(id);if(innerWidth<1021)$("detail").scrollIntoView({behavior:"smooth",block:"start"});}
function button(label,cls,fn){const b=node("button","button "+cls,label);b.type="button";b.onclick=fn;return b;}
async function mutate(path,body){state.busy=true;try{await api(path,{method:"POST",body:JSON.stringify(body||{})});await refresh(false);if(state.selected)await detail(state.selected);}catch(e){showError(e.message);}finally{state.busy=false;}}
async function detail(id){
 try{
  const data=await api("/api/ops/conversations/"+encodeURIComponent(id));if(id!==state.selected)return;const r=data.conversation,box=$("detail");
  const oldScroll=box.querySelector(".conversation")?.scrollTop||0;
  const header=node("div","detail-header");header.append(node("h2","",r.awb));const meta=node("div","meta");meta.append(node("span","",r.brand+" · "+(langs[r.lang]||r.lang)),badge(r.status));header.append(meta);
  const actions=node("div","detail-actions"),link=node("a","button secondary","Open customer chat ↗");link.href="/chat/"+encodeURIComponent(id);link.target="_blank";link.rel="noopener";actions.append(link);
  if(!["resolved","closed","opted_out"].includes(r.status)&&r.phase!=="pending"){actions.append(button(r.takeover?"Return to AI":"Take over",r.takeover?"secondary":"primary",()=>mutate("/api/ops/conversations/"+id+"/takeover",{active:!r.takeover})))}
  if(r.phase==="pending"){actions.append(button("Retry verified operation","primary",()=>mutate("/api/ops/conversations/"+id+"/retry",{})))}
  header.append(actions);
  const tabs=node("div","tabs");for(const [key,label] of [["conversation","Conversation"],["timeline","Timeline"]]){const b=node("button",state.tab===key?"on":"",label);b.onclick=()=>{state.tab=key;detail(id)};tabs.append(b);}
  box.replaceChildren(header,tabs);
  if(state.tab==="conversation"){
   const chat=node("div","conversation");data.messages.forEach(m=>{const wrap=node("div","bubble-wrap "+m.role);wrap.append(node("div","bubble",m.text),node("div","message-meta",(m.role==="assistant"?"AI assistant":m.role==="operator"?"Operator":"Customer")+" · "+time(m.at)));chat.append(wrap);});if(!data.messages.length)chat.append(node("div","empty","No messages yet."));box.append(chat);chat.scrollTop=oldScroll||chat.scrollHeight;
   if(r.takeover&&r.status==="human"){const form=node("form","operator-form");const input=node("input");input.id="operator-input";input.placeholder="Message customer…";input.required=true;form.append(input,node("button","button primary","Send"));form.onsubmit=e=>{e.preventDefault();mutate("/api/ops/conversations/"+id+"/message",{text:input.value})};box.append(form)}
   box.append(node("p","privacy","Customer replies are summarised, and personal address details are redacted. Open the customer chat to test the full flow."));
  }else{
   const timeline=node("div","timeline");data.timeline.forEach(v=>{const item=node("div","timeline-item");item.append(node("strong","",events[v.kind]||v.kind.replaceAll("_"," ")),node("p","",v.detail+" · "+time(v.at)));timeline.append(item)});box.append(timeline);
  }
 }catch(e){showError(e.message)}
}
async function boot(){
 try{const config=await api("/api/config");state.mode=config.mode;$("mode").textContent=state.mode==="demo"?"Offline demo":"Live TMS";$("mode").className="pill "+(state.mode==="demo"?"neutral":"good");$("demo-note").classList.toggle("hidden",state.mode!=="demo");$("sync").textContent=state.mode==="demo"?"↻ Refresh":"↻ Sync shipments";await refresh();}catch(e){showError(e.message)}
}
$("auth-form").onsubmit=e=>{e.preventDefault();state.token=$("ops-token").value;sessionStorage.setItem("ops-token",state.token);refresh()};
for(const id of ["search","status","reason"])$(id).addEventListener(id==="search"?"input":"change",renderRows);
$("sync").onclick=async()=>{if(state.mode==="live")await mutate("/api/ops/sync",{});else await refresh();};
$("reset").onclick=async()=>{if(!confirm("Reset only the synthetic demo conversations?"))return;state.selected=null;await mutate("/api/ops/demo-reset",{});location.reload()};
$("start-form").onsubmit=async e=>{e.preventDefault();try{const data=await api("/api/ops/start",{method:"POST",body:JSON.stringify({awb:$("awb").value.trim()})});await refresh(false);await select(data.conversation_id);$("awb").value="";}catch(e){showError(e.message)}};
boot();setInterval(()=>{if(!state.busy)refresh()},5000);
