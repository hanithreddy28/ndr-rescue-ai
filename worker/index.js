// NDR Rescue hosted runtime: D1 persistence, restricted delivery dialogue,
// fixed-origin sandbox requests and a separate anonymous synthetic demo.
const BASE="https://d2fx6o52qv8n2b.cloudfront.net";
const ENC=new TextEncoder(),DEC=new TextDecoder();
const now=()=>Date.now()/1000;
const uuid=()=>crypto.randomUUID();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...headers}});
class ApiError extends Error{constructor(status,message){super(message);this.status=status}}
function assert(ok,status,message){if(!ok)throw new ApiError(status,message)}
const normalize=s=>String(s).normalize("NFKC").toLowerCase().trim();
const contains=(s,...words)=>words.some(w=>s.includes(w));
function b64(bytes){return btoa(String.fromCharCode(...new Uint8Array(bytes)))}
function unb64(s){return Uint8Array.from(atob(s),c=>c.charCodeAt(0))}
async function digest(s){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",ENC.encode(s))),b=>b.toString(16).padStart(2,"0")).join("")}
async function keyFor(env){assert(env.STORE_SECRET,503,"Server storage key is not configured");return crypto.subtle.importKey("raw",await crypto.subtle.digest("SHA-256",ENC.encode(env.STORE_SECRET)),{name:"AES-GCM"},false,["encrypt","decrypt"])}
async function seal(env,value){const iv=crypto.getRandomValues(new Uint8Array(12)),c=await crypto.subtle.encrypt({name:"AES-GCM",iv},await keyFor(env),ENC.encode(String(value)));return b64(iv)+"."+b64(c)}
async function unseal(env,value){if(!value)return "";const [i,c]=value.split(".");return DEC.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(i)},await keyFor(env),unb64(c)))}
async function customerHash(env,phone,awb){const k=await crypto.subtle.importKey("raw",ENC.encode(env.STORE_SECRET),{name:"HMAC",hash:"SHA-256"},false,["sign"]);return b64(await crypto.subtle.sign("HMAC",k,ENC.encode(phone||awb)))}
const db=(env,sql,...v)=>env.DB.prepare(sql).bind(...v);
const first=(env,sql,...v)=>db(env,sql,...v).first();
const all=async(env,sql,...v)=>(await db(env,sql,...v).all()).results||[];
const run=(env,sql,...v)=>db(env,sql,...v).run();
async function addEvent(env,id,kind,detail=""){await run(env,"INSERT INTO events(conversation,kind,detail,at) VALUES(?,?,?,?)",id,kind,detail,now())}
async function addMessage(env,id,role,text){await run(env,"INSERT INTO messages(conversation,role,text,at) VALUES(?,?,?,?)",id,role,text,now())}
async function rowById(env,id){const row=await first(env,"SELECT * FROM conversations WHERE id=?",id);if(row)row.draft=row.draft?JSON.parse(await unseal(env,row.draft)):{};return row}
async function update(env,id,fields){const allowed=new Set(["lang","draft","phase","status","action","created","updated","resolved","reminder","replies","takeover"]);
 for(const k of Object.keys(fields))assert(allowed.has(k),500,"Invalid state field");
 fields={...fields,updated:fields.updated??now()};
 if("draft" in fields)fields.draft=Object.keys(fields.draft).length?await seal(env,JSON.stringify(fields.draft)):"";
 const entries=Object.entries(fields);await run(env,"UPDATE conversations SET "+entries.map(([k])=>k+"=?").join(",")+" WHERE id=?",...entries.map(([,v])=>v),id)}
async function locked(env,id,fn){
 const token=uuid();
 for(let i=0;i<24;i++){
  const got=await run(env,"UPDATE conversations SET lock_id=?,lock_until=? WHERE id=? AND lock_until<?",token,now()+180,id,now());
  if(got.meta?.changes===1){try{return await fn()}finally{await run(env,"UPDATE conversations SET lock_id=NULL,lock_until=0 WHERE id=? AND lock_id=?",id,token)}}
  await sleep(150);
 }throw new ApiError(409,"Conversation is processing another message. Please try again.");
}
const transcript=(env,id)=>all(env,"SELECT role,text,at FROM messages WHERE conversation=? ORDER BY seq",id);
const timeline=(env,id)=>all(env,"SELECT kind,detail,at FROM events WHERE conversation=? ORDER BY seq",id);
function say(lang,key,args={}){return (COPY[lang]?.[key]||COPY.en[key]||"").replace(/\{(\w+)\}/g,(_,k)=>String(args[k]??""))}
function initial(reason,brand,lang){const k={ADDRESS_ISSUE:"address",CUSTOMER_REFUSED:"refused",COD_NOT_READY:"cash"}[reason]||"retry";return say(lang,"intro",{brand})+say(lang,k)}
async function emit(env,row,key,args={}){const text=say(row.lang,key,args);await addMessage(env,row.id,"assistant",key==="confirm_address"?"[Address details securely captured]":text);return [text]}
function preferred(event){const lang=normalize(event.customer?.preferred_language||event.language||"en");return {english:"en",hindi:"hi",tamil:"ta","hi-in":"hi","ta-in":"ta","hi-latn":"hinglish"}[lang]||(["en","hi","ta","hinglish"].includes(lang)?lang:"en")}
async function begin(env,scope,key,event){
 const tenant=await digest(key),ndr=String(event.ndr_id||event.awb),awb=String(event.awb),id=uuid(),lang=preferred(event);
 const hash=await customerHash(env,String(event.customer?.phone||""),awb);
 const opted=await first(env,"SELECT 1 AS found FROM optouts WHERE tenant=? AND customer_hash=?",tenant,hash);
 const status=opted?"opted_out":event._ndr_status==="closed"?"closed":"waiting";
 const insert=db(env,"INSERT OR IGNORE INTO conversations(id,scope,tenant,ndr,awb,brand,reason,lang,city,customer_hash,encrypted_key,status,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",id,scope,tenant,ndr,awb,String(event.brand||"Unknown"),String(event.reason_code||"CUSTOMER_NOT_REACHABLE"),lang,String(event.address?.city||""),hash,await seal(env,key),status,now(),now());
 const result=await insert.run();
 if(result.meta?.changes===1){await addEvent(env,id,"ndr_received",event.reason_code||"CUSTOMER_NOT_REACHABLE");
  const intro=status==="waiting"?initial(event.reason_code,String(event.brand||"Unknown"),lang):null;
  if(intro){await addMessage(env,id,"assistant",intro);await addEvent(env,id,"contacted","Delivery chat opened")}
  return {row:await rowById(env,id),replies:intro?[intro]:[],created:true};
 }
 const existing=await first(env,"SELECT id FROM conversations WHERE scope=? AND tenant=? AND ndr=?",scope,tenant,ndr),row=await rowById(env,existing.id);
 const messages=await transcript(env,row.id);
 return {row,replies:["waiting","human"].includes(row.status)?messages.filter(m=>m.role==="assistant").slice(0,1).map(m=>m.text):[],created:false};
}
// Maintain a durable sliding-window count across Worker isolates.
async function limit(env,tenant){
 for(let i=0;i<65;i++){
  await run(env,"DELETE FROM rate_calls WHERE tenant=? AND at<?",tenant,now()-60);
  const r=await run(env,"INSERT INTO rate_calls(id,tenant,at) SELECT ?,?,? WHERE (SELECT count(*) FROM rate_calls WHERE tenant=? AND at>?)<30",uuid(),tenant,now(),tenant,now()-60);
  if(r.meta?.changes===1)return;
  await sleep(1000)
 }
 throw new ApiError(429,"TMS request limit reached; retry later");
}
async function tmsRequest(env,key,method,path,body=null,operation=null){
 const tenant=await digest(key),tries=method==="GET"||operation?5:1;
 for(let i=0;i<tries;i++){
  await limit(env,tenant);let delay=500*2**i+Math.random()*200;
  try{
   const headers={Authorization:"Bearer "+key};
   if(body!==null)headers["Content-Type"]="application/json";
   if(operation)headers["Idempotency-Key"]=operation;
   const response=await (env.TEST_FETCH||fetch)(BASE+path,{method,headers,body:body!==null?JSON.stringify(body):undefined,signal:AbortSignal.timeout(18000)});
   if(response.ok){const raw=await response.text();return raw?JSON.parse(raw):{}}
   if(![408,429,500,502,503,504].includes(response.status))throw new ApiError(response.status,"TMS rejected the request (HTTP "+response.status+")");
   const ra=response.headers.get("Retry-After");if(ra&&/^\d+$/.test(ra))delay=Number(ra)*1000;
  }catch(e){if(e instanceof ApiError)throw e}
  if(i<tries-1)await sleep(Math.min(60000,delay))
 }
 throw new ApiError(503,"TMS outcome could not be verified");
}
function unpack(data){if(Array.isArray(data))return [data,null];for(const k of ["events","data","items","ndrs","results","ndr_events"]){if(Array.isArray(data[k]))return [data[k],data.next_page??data.pagination?.next_page??null];if(data[k]&&typeof data[k]==="object"){const [items,next]=unpack(data[k]);if(items.length)return [items,data.next_page??next]}}return [data.awb?[data]:[],null]}
async function getNdr(env,key,awb){
 for(const status of ["open","closed"]){const [items]=unpack(await tmsRequest(env,key,"GET","/v1/ndr?status="+status+"&page=1&per_page=50&awb="+encodeURIComponent(awb)));const e=items.find(v=>String(v.awb)===awb);if(e)return {...e,_ndr_status:status}}
 throw new ApiError(404,"No NDR found for this AWB");
}
async function serviceable(env,row,pin){if(row.scope.startsWith("demo:"))return /^[1-9]\d{5}$/.test(pin)&&!["999999","111111","123456"].includes(pin);
 const key=await unseal(env,row.encrypted_key);try{let d=await tmsRequest(env,key,"GET","/v1/pincodes/"+pin);d=d.data||d;return (d.serviceable??d.is_serviceable??d.valid)===true}catch(e){if([400,404,422].includes(e.status))return false;throw e}}
const routes={reattempt:"reattempt",address_update:"address",prepaid:"payment-mode",rto:"rto",opt_out:"opt-out"};
function stable(value){return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))))}
async function commit(env,row,action,payload,stop=false){
 const id=row.id,token=await digest(row.tenant+row.ndr+action+stable(payload));
 await run(env,"INSERT OR IGNORE INTO operations(id,conversation,action,payload,status,at) VALUES(?,?,?,?,?,?)",token,id,action,await seal(env,JSON.stringify(payload)),"pending",now());
 if(stop){
  await env.DB.batch([db(env,"INSERT OR IGNORE INTO optouts(tenant,customer_hash) VALUES(?,?)",row.tenant,row.customer_hash),
   db(env,"UPDATE conversations SET status='opted_out',resolved=?,action='opt_out',phase='done',draft='',takeover=0 WHERE tenant=? AND customer_hash=? AND id!=?",now(),row.tenant,row.customer_hash,id)]);
  await update(env,id,{status:"opted_out",takeover:0,action:"opt_out",phase:"pending",draft:{action,...payload},resolved:now()});
 }else await update(env,id,{status:"writing",phase:"pending",draft:{action,...payload}});
 await addEvent(env,id,"write_attempted",action);
 try{
  const op=await first(env,"SELECT status FROM operations WHERE id=?",token);
  if(op.status!=="succeeded"&&!row.scope.startsWith("demo:"))
   await tmsRequest(env,await unseal(env,row.encrypted_key),"POST","/v1/shipments/"+encodeURIComponent(row.awb)+"/"+routes[action],payload,token);
  await run(env,"UPDATE operations SET status='succeeded' WHERE id=?",token)
 }catch(e){
  const uncertain=!e.status||e.status>=500||[408,429].includes(e.status);
  await run(env,"UPDATE operations SET status=? WHERE id=?",uncertain?"uncertain":"rejected",token);
  if(stop){await addEvent(env,id,"opt_out_sync_pending","TMS opt-out not acknowledged");return emit(env,row,"stop")}
  await update(env,id,{status:"needs_review",phase:uncertain?"pending":"collect",draft:uncertain?{action,...payload}:{},takeover:0});
  await addEvent(env,id,"write_not_verified",uncertain?"TMS result uncertain":"TMS rejected request");
  return emit(env,row,"failed")
 }
 await update(env,id,{status:stop?"opted_out":"resolved",phase:"done",action,draft:{},resolved:now(),takeover:0});
 await addEvent(env,id,"write_succeeded",action);
 if(stop)return emit(env,row,"stop");
 return action==="reattempt"?emit(env,row,"done_retry",{date:payload.date,slot:say(row.lang,payload.slot)}):emit(env,row,{address_update:"done_address",prepaid:"done_prepaid",rto:"done_rto"}[action]);
}
async function prepare(env,row,action,payload,copy,args={}){await update(env,row.id,{draft:{action,...payload},phase:"confirm",status:"waiting"});await addEvent(env,row.id,"confirmation_requested",action);return emit(env,row,copy,args)}
// Local language and structured intent extraction: the same policy as the Python pilot.
function language(t,def="en"){
 if(/[\u0b80-\u0bff]/.test(t))return "ta";if(/[\u0900-\u097f]/.test(t))return "hi";
 if(/\b(haan|han|nahi|nahin|hai|tha|theek|sahi|aaj|kal|parso|parson|subah|shaam|dopahar|bhej|karo|karna|chahiye|wapas|paas|mera|mujhe|kaise|bhaiya|ghar|bekaar|pagal|doon|lunga|mat|abhi|bhejna|wala|waala)\b/.test(t))return "hinglish";
 if(/\b(yes|correct|please|deliver|tomorrow|want|cancel|address|payment|refund|offer|morning|afternoon|evening|return|stop)\b/.test(t)&&(!["yes","correct","stop"].includes(t)||def==="en"))return "en";return def;
}
const optout=t=>/^stop(?:\b|$)/.test(t)||contains(t,"unsubscribe","opt out","don't message","do not message","message mat","message nahi","संदेश बंद","मैसेज बंद","செய்திகளை நிறுத்த");
const abusive=t=>contains(t,"idiot","useless","go to hell","fuck","stupid","worst company","shut up","pagal","bekaar","dimaag mat","बेकार","परेशान मत","बेवकूफ","பயனற்ற","தொல்லை செய்யா","முட்டாள்");
const forbidden=t=>contains(t,"discount","refund","free delivery","cashback","off price","छूट","रिफंड","पैसे वापस","தள்ளுபடி","பணத்தைத் திருப்ப","मुफ्त","இலவச");
const refusal=t=>contains(t,"never ordered","did not order","didn't order","not ordered","not my order","don't want","do not want","cancel","return it","return to sender","refuse","wrong order","not interested","nahi chahiye","nahin chahiye","wapas","order hi nahi","order nahi","रद्द","नहीं चाहिए","वापस","ऑर्डर नहीं","வேண்டாம்","ரத்து","திருப்பி","ஆர்டர் செய்யவில்லை");
const prepaid=t=>contains(t,"online pay","pay online","prepaid","upi","payment link","online instead","online payment","card payment","ऑनलाइन","यूपीआई","ஆன்லைன","முன்பணம்");
const offTopic=t=>contains(t,"cricket","score","recommend a good phone","phone batao","match kaun","match score","weather","football","joke","मैच","मौसम","மேட்ச்","வானிலை");
function yes(t){return !contains(t,"not correct","not right","don't","do not","no,","no ","nahi","nahin","नहीं","இல்லை","வேண்டாம்")&&/^(yes\b|yep\b|yeah\b|yup\b|correct\b|confirm\b|confirmed\b|ok(?:ay)?\b|sure\b|that's right|done\b|haan\b|han\b|ha\b|ji\b|sahi\b|theek\b|हाँ|हां|जी|सही|ठीक|ஆம்|ஆமாம்|சரி)/.test(t)}
const no=t=>/^(no\b|not correct|not right|nahi\b|nahin\b|नहीं|இல்லை|தவறு)/.test(t);
const ist=()=>new Date(Date.now()+19800000).toISOString().slice(0,10);
function addDays(s,n){const d=new Date(s+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
function dateSlot(t,ref=ist()){
 let date=null,slot=null;
 for(const [s,words] of Object.entries({morning:["morning","subah","savere","सुबह","सवेरे","காலை"],afternoon:["afternoon","dopahar","dopehar","दोपहर","மதியம்"],evening:["evening","shaam","sham","शाम","மாலை"]}))if(contains(t,...words))slot=s;
 const iso=t.match(/\b(\d{4}-\d{2}-\d{2})\b/);
 if(iso)date=iso[1];
 else if(contains(t,"day after tomorrow","parso","parson","परसों","परसो","நாளை மறுநாள்","நாளைமறுநாள்"))date=addDays(ref,2);
 else if(contains(t,"three days","3 days","3 din","तीन दिन","மூன்று நாட்களில்"))date=addDays(ref,3);
 else if(contains(t,"tomorrow","next day","कल","நாளை")||/\bkal\b/.test(t))date=addDays(ref,1);
 else if(contains(t,"today","tonight","aaj","आज","இன்று"))date=ref;
 else if(contains(t,"next week","agle hafte","अगले हफ्ते","அடுத்த வாரம்"))date="invalid";
 else for(const [i,d] of ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"].entries())if(new RegExp("\\b"+d+"\\b").test(t)){date=addDays(ref,(i-new Date(ref+"T00:00:00Z").getUTCDay()+7)%7);break}
 const clock=t.match(/\b(\d{1,2})(?::\d{2})?\s*(am|pm)\b/);if(!slot&&clock){const h=Number(clock[1])%12+(clock[2]==="pm"?12:0);slot=h<12?"morning":h<17?"afternoon":"evening"}
 return [date,slot];
}
function validDate(date,ref){if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;const d=new Date(date+"T00:00:00Z");return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===date&&date>=ref&&date<=addDays(ref,3)&&d.getUTCDay()!==0}
const PIN="(?:pin\\s*code|pincode|postal\\s*code|\\bpin\\b|पिनकोड|पिन कोड|பின்கோடு|அஞ்சல் குறியீடு)";
function parts(raw,draft){
 const result={...draft};let t=raw.trim();
 const digits=t.match(/(?<!\d)(\d{6})(?!\d)/);
 if(digits)result.pincode=digits[1];
 else if(new RegExp(PIN+"\\s*[:=]?\\s*\\d+","i").test(t))result.pincode="";
 t=t.replace(/^.*?(?:full address\s*:|it is\s+|correct address\s*:|new address\s*:|address is\s*:|my address is\s+)/i,"");
 t=t.replace(/^(?:(?:the )?address is wrong|address galat hai|ghar ka number missing tha|house no is missing|पता गलत है|முகவரி தவறு)[.।,:\s]+/i,"");
 const trim=s=>s.replace(/^[ ,.;।]+|[ ,.;।]+$/g,"");
 t=trim(t.replace(new RegExp(PIN+"\\s*[:=]?\\s*\\d{4,8}\\b.*$","i"),""));
 const tail=t.match(/[,\s]+(\d{5,6})\s*[.।]?$/);if(tail){if(tail[1].length!==6)result.pincode="";t=trim(t.slice(0,tail.index))}
 let m=t.match(/(?:^|[,;]\s*|\s+)(?:near|landmark|opposite|beside|next to|पास|அருகில்)\s*[:=]?\s*(.+)$/i);
 if(m&&trim(m[1])){result.landmark=trim(m[1]);t=trim(t.slice(0,m.index))}
 else{m=t.match(/(?:^|,\s*)([^,;]+?)\s*(?:ke paas|के पास|அருகில்)\s*$/i);if(m){result.landmark=trim(m[1]);t=trim(t.slice(0,m.index))}}
 t=t.replace(/^(?:line1|address|house address)\s*[:=]\s*/i,"");
 if(/\d/.test(t)&&t.length>6&&!/^\d+$/.test(t)&&!/\b(sorry|maaf|correct|pincode|pin code)\b/i.test(t)&&!contains(t,"माफ़","மன்னிக்க"))result.line1=t;
 else if(!result.landmark&&result.line1&&!digits&&t.length>2&&!yes(normalize(t))&&!no(normalize(t)))result.landmark=t;
 return result;
}
async function confirmRetry(env,row,draft,ref){
 if(draft.date&&!validDate(draft.date,ref)){delete draft.date;await update(env,row.id,{draft,phase:"collect"});await addEvent(env,row.id,"date_rejected","Outside delivery policy");return emit(env,row,"invalid_day")}
 if(!draft.date)return emit(env,row,"day");if(!draft.slot)return emit(env,row,"slot");
 return prepare(env,row,"reattempt",{date:draft.date,slot:draft.slot,note:"Customer confirmed via NDR Rescue chat"},"confirm_retry",{date:draft.date,slot:say(row.lang,draft.slot)});
}
async function confirmAddress(env,row,draft){
 if(!draft.line1)return emit(env,row,"missing_line");if(!draft.landmark)return emit(env,row,"missing_landmark");
 const pin=draft.pincode||"";
 if(!/^[1-9]\d{5}$/.test(pin)){if("pincode" in draft)await addEvent(env,row.id,"pincode_rejected","Invalid format");return emit(env,row,"pincode" in draft?"pin_bad":"missing_pin")}
 let valid=false;try{valid=await serviceable(env,row,pin)}catch{await addEvent(env,row.id,"pincode_check_failed","Awaiting TMS");return emit(env,row,"failed")}
 if(!valid){delete draft.pincode;await update(env,row.id,{draft,phase:"collect"});await addEvent(env,row.id,"pincode_rejected","Not serviceable");return emit(env,row,"pin_bad")}
 await addEvent(env,row.id,"pincode_validated","Serviceable");
 const payload={line1:draft.line1,landmark:draft.landmark,pincode:pin,city:row.city};
 return prepare(env,row,"address_update",payload,"confirm_address",payload);
}
function safeSummary(t,old,reason,ref){
 if(optout(t))return "STOP";if(abusive(t))return "[Abusive customer message]";if(forbidden(t))return "[Customer asked about discounts/refunds]";if(offTopic(t))return "[Off-topic customer message]";
 if(yes(t)&&t.length<32)return "[Customer confirmed]";
 if(reason==="ADDRESS_ISSUE"||old.action==="address_update"||contains(t,"address","पता","முகவரி","pincode","landmark"))return "[Address details securely captured]";
 if(refusal(t))return "[Customer asked to return parcel]";if(prepaid(t))return "[Customer asked for online payment]";
 const [d,s]=dateSlot(t,ref);return d||s?"[Customer requested "+(d||"a delivery date")+", "+(s||"slot not specified")+"]":"[Customer message received]";
}
// Character n-gram TF-IDF matching. Only proposes clarification or confirmation.
function features(text){const a=Array.from(" "+normalize(text).replace(/\s+/g," ")+" "),v=new Map();for(const n of [2,3,4])for(let i=0;i+n<=a.length;i++){const k=a.slice(i,i+n).join("");v.set(k,(v.get(k)||0)+1)}return v}
const docs=Object.entries(EXAMPLES).flatMap(([label,items])=>items.map(text=>[label,features(text)]));
const df=new Map();for(const [,f] of docs)for(const k of f.keys())df.set(k,(df.get(k)||0)+1);
function vector(f){const v=new Map();let norm=0;for(const [k,n] of f)if(df.has(k)){const w=n*(Math.log((docs.length+1)/(df.get(k)+1))+1);v.set(k,w);norm+=w*w}norm=Math.sqrt(norm)||1;for(const [k,w] of v)v.set(k,w/norm);return v}
const profiles=docs.map(([l,f])=>[l,vector(f)]);
function infer(t){if(t.length<12)return null;const v=vector(features(t)),scores=new Map();for(const [l,p] of profiles){let x=0;for(const [k,w] of v)x+=w*(p.get(k)||0);scores.set(l,Math.max(scores.get(l)||0,x))}const best=[...scores].sort((a,b)=>b[1]-a[1]);return best[0][1]>=.52&&best[0][1]-best[1][1]>=.12?best[0][0]:null}
async function handle(env,id,raw,ref=ist()){
 return locked(env,id,async()=>{
  const row=await rowById(env,id);assert(row,404,"Conversation not found");
  if(["closed","opted_out"].includes(row.status))return [];
  const t=normalize(raw);if(!t)return [];
  row.lang=language(t,row.lang);const old=row.draft;
  await addMessage(env,id,"customer",safeSummary(t,old,row.reason,ref));await update(env,id,{lang:row.lang,replies:row.replies+1});
  if(optout(t))return commit(env,row,"opt_out",{},true);
  if(row.status==="resolved"||row.takeover)return [];
  if(row.phase==="pending"){if((yes(t)||t==="retry")&&old.action){const {action,...payload}=old;return commit(env,row,action,payload)}return emit(env,row,"failed")}
  if(abusive(t)){await update(env,id,{status:"needs_review",phase:"done",action:"close_politely",draft:{},takeover:1,resolved:now()});await addEvent(env,id,"handoff","Abuse; no TMS mutation");return emit(env,row,"abuse")}
  if(forbidden(t)){await addEvent(env,id,"policy_guard","Restricted promise declined");return emit(env,row,"no_promise")}
  if(offTopic(t)){await addEvent(env,id,"redirected","Off-topic");return emit(env,row,"redirect")}
  const [date,slot]=dateSlot(t,ref);
  if(row.phase==="confirm"&&yes(t)&&!date&&!slot&&!/\d{5,6}/.test(t)&&!(refusal(t)&&old.action!=="rto")&&old.action){
   const {action,...payload}=old;
   if(action==="reattempt"&&!validDate(payload.date,ref)){await update(env,id,{phase:"collect",draft:{action,slot:old.slot}});return emit(env,row,"invalid_day")}
   return commit(env,row,action,payload);
  }
  if(refusal(t))return prepare(env,row,"rto",{reason:"Customer confirmed refusal / not ordered"},"confirm_rto");
  if(prepaid(t))return prepare(env,row,"prepaid",{mode:"prepaid"},"confirm_prepaid");
  if(date||slot){const draft=old.action==="reattempt"?{...old}:{action:"reattempt"};if(date)draft.date=date;if(slot)draft.slot=slot;await update(env,id,{draft,phase:"collect",status:"waiting"});return confirmRetry(env,row,draft,ref)}
  const addressContext=row.reason==="ADDRESS_ISSUE"||old.action==="address_update"||contains(t,"address","पता","முகவரி","pincode","landmark");
  if(addressContext&&!(no(t)&&t.length<15)){
   let draft=old.action==="address_update"?{...old}:{action:"address_update"};
   if(!yes(t)||/(?<!\d)\d{5,6}(?!\d)/.test(t))draft=parts(raw,draft);
   await update(env,id,{draft,phase:"collect",status:"waiting"});return confirmAddress(env,row,draft)
  }
  if(row.phase==="confirm"&&no(t)){await update(env,id,{phase:"collect",draft:{}});return emit(env,row,"redirect")}
  const inferred=infer(t);
  if(inferred==="return")return prepare(env,row,"rto",{reason:"Customer confirmed refusal / not ordered"},"confirm_rto");
  if(inferred==="prepaid")return prepare(env,row,"prepaid",{mode:"prepaid"},"confirm_prepaid");
  if(inferred==="address"){await update(env,id,{phase:"collect",draft:{action:"address_update"}});return emit(env,row,"address")}
  if(inferred==="reschedule")return emit(env,row,"day");
  if(row.reason==="CUSTOMER_REFUSED"&&yes(t))return emit(env,row,"retry");
  if(row.reason==="COD_NOT_READY")return emit(env,row,"cash");
  if(old.action==="reattempt")return confirmRetry(env,row,old,ref);
  return emit(env,row,row.reason==="CUSTOMER_REFUSED"?"refused":"retry");
 });
}
// A public visitor gets a separate synthetic inbox. Actual evaluator data is never
// exposed through the demo inbox or the browser chat endpoints.
const demoEvents=[
 ["WAKEFIT","CUSTOMER_NOT_REACHABLE","en","Mumbai"],
 ["boAt","ADDRESS_ISSUE","hinglish","Delhi"],
 ["Bewakoof","CUSTOMER_REFUSED","hi","Lucknow"],
 ["Snitch","COD_NOT_READY","ta","Chennai"],
 ["Lenskart","FUTURE_DELIVERY_REQUESTED","en","Bengaluru"],
 ["The Souled Store","ADDRESS_ISSUE","en","Hyderabad"]
].map(([brand,reason_code,preferred_language,city],i)=>({awb:"DLV-DEMO-"+(1001+i),ndr_id:"NDR-DEMO-"+(1+i),brand,reason_code,customer:{preferred_language},address:{city}}));
function session(req){
 const raw=req.headers.get("Cookie")||"",match=raw.match(/(?:^|;\s*)ndr_demo=([0-9a-f-]{36})(?:;|$)/i);
 return {id:match?match[1]:uuid(),fresh:!match};
}
function scopeOf(env,s){return env.TMS_API_KEY?"ops":"demo:"+s.id}
function opsAuth(req,env){if(env.TMS_API_KEY)assert(env.OPS_TOKEN,503,"Configure OPS_TOKEN before enabling the live console");if(env.OPS_TOKEN&&env.TMS_API_KEY)assert(req.headers.get("X-Ops-Token")===env.OPS_TOKEN,401,"Operations access token required.")}
const publicRow=r=>Object.fromEntries(["id","awb","brand","reason","lang","status","action","created","updated","resolved","reminder","replies","takeover","phase"].map(k=>[k,r[k]]));
async function scopeRow(env,id,scope){const row=await rowById(env,id);assert(row&&row.scope===scope,404,"Conversation not found");return row}
async function chatRow(env,id){const row=await rowById(env,id);assert(row&&(row.scope==="ops"||row.scope.startsWith("demo:")),404,"Conversation not found");return row}
async function seed(env,scope){
 if(await first(env,"SELECT 1 AS found FROM conversations WHERE scope=? LIMIT 1",scope))return;
 for(const e of demoEvents)await begin(env,scope,scope,e);
}
async function start(env,scope,key,awb){
 assert(typeof awb==="string"&&/^[A-Za-z0-9_-]{2,100}$/.test(awb),422,"Invalid AWB");
 let e;if(scope.startsWith("demo:")){e=demoEvents.find(x=>x.awb===awb);assert(e,404,"No demo shipment found")}else e=await getNdr(env,key,awb);
 return begin(env,scope,key,e);
}
async function reminders(env,scope){
 const firstDelay=600,secondDelay=600;
 const rows=await all(env,"SELECT id FROM conversations WHERE scope=? AND status='waiting' AND takeover=0 AND updated<? LIMIT 20",scope,now()-Math.min(firstDelay,secondDelay));
 for(const {id} of rows)await locked(env,id,async()=>{
  const r=await rowById(env,id);if(!r||r.status!=="waiting"||r.takeover)return;
  if(now()-r.updated<(r.reminder?secondDelay:firstDelay))return;
  if(r.reminder){await update(env,id,{status:"needs_review",takeover:1});await addEvent(env,id,"handoff","No reply after one reminder")}
  else{await update(env,id,{reminder:1});await addEvent(env,id,"reminder_sent","Only reminder");await emit(env,r,"reminder")}
 }).catch(()=>{});
 // Failed opt-outs stay locally effective; retry the same remote operation
 // without emitting another message.
 const pending=await all(env,"SELECT id FROM conversations WHERE scope=? AND status='opted_out' AND phase='pending' AND updated<? LIMIT 5",scope,now()-120);
 for(const {id} of pending)await locked(env,id,async()=>{
  const r=await rowById(env,id);if(r.phase!=="pending")return;await update(env,id,{});
  const token=await digest(r.tenant+r.ndr+"opt_out"+stable({}));
  try{if(!r.scope.startsWith("demo:"))await tmsRequest(env,await unseal(env,r.encrypted_key),"POST","/v1/shipments/"+encodeURIComponent(r.awb)+"/opt-out",{},token);
   await run(env,"UPDATE operations SET status='succeeded' WHERE id=?",token);
   await update(env,id,{phase:"done",draft:{}});await addEvent(env,id,"write_succeeded","opt_out");
  }catch{await addEvent(env,id,"opt_out_sync_pending","Retry scheduled")}
 }).catch(()=>{});
}
async function pollPage(env,force=false){
 if(!env.TMS_API_KEY)return {demo:true,imported:0};
 const scope="ops";
 await run(env,"INSERT OR IGNORE INTO polling(scope,page,last_sync,imported) VALUES(?,1,NULL,0)",scope);
 const p=await first(env,"SELECT * FROM polling WHERE scope=?",scope);
 if(!force&&p.page===1&&p.last_sync&&now()-p.last_sync<120)return;
 const claim=await run(env,"UPDATE polling SET running_until=? WHERE scope=? AND running_until<?",now()+120,scope,now());
 if(claim.meta?.changes!==1)return;
 try{
  const result=await tmsRequest(env,env.TMS_API_KEY,"GET","/v1/ndr?status=open&per_page=50&page="+p.page),[events,next]=unpack(result);
  let imported=0;
  // Batch persist the page: each new shipment has an intro and timeline in the same batch.
  const key=env.TMS_API_KEY,tenant=await digest(key),encrypted=await seal(env,key);
  const prepared=[];
  for(const e of events){if(!e.awb)continue;
   const ndr=String(e.ndr_id||e.awb),id=uuid(),hash=await customerHash(env,String(e.customer?.phone||""),String(e.awb));
   const old=await first(env,"SELECT id FROM conversations WHERE scope=? AND tenant=? AND ndr=?",scope,tenant,ndr);
   if(old)continue;
   const opted=await first(env,"SELECT 1 AS found FROM optouts WHERE tenant=? AND customer_hash=?",tenant,hash);
   const status=opted?"opted_out":"waiting",brand=String(e.brand||"Unknown"),reason=String(e.reason_code||"CUSTOMER_NOT_REACHABLE"),lang=preferred(e);
   prepared.push({id,e,ndr,hash,status,brand,reason,lang});
  }
  for(const x of prepared){
   const {id,e,ndr,hash,status,brand,reason,lang}=x;
   const stmts=[db(env,"INSERT OR IGNORE INTO conversations(id,scope,tenant,ndr,awb,brand,reason,lang,city,customer_hash,encrypted_key,status,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",id,scope,tenant,ndr,String(e.awb),brand,reason,lang,String(e.address?.city||""),hash,encrypted,status,now(),now()),
    db(env,"INSERT INTO events(conversation,kind,detail,at) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM conversations WHERE id=?)",id,"ndr_received",reason,now(),id)];
   if(status==="waiting"){stmts.push(db(env,"INSERT INTO messages(conversation,role,text,at) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM conversations WHERE id=?)",id,"assistant",initial(reason,brand,lang),now(),id));stmts.push(db(env,"INSERT INTO events(conversation,kind,detail,at) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM conversations WHERE id=?)",id,"contacted","Delivery chat opened",now(),id))}
   const res=await env.DB.batch(stmts);if(res[0].meta?.changes)imported++;
  }
  await run(env,"UPDATE polling SET page=?,last_sync=?,error=NULL,imported=imported+?,running_until=0 WHERE scope=?",next??1,now(),imported,scope);
  return {imported,more:next!==null};
 }catch(e){await run(env,"UPDATE polling SET error=?,running_until=0 WHERE scope=?","TMS sync unavailable; retry later",scope);return {error:"TMS sync unavailable"}}
}
async function opsList(env,scope){
 if(scope.startsWith("demo:"))await seed(env,scope);
 await reminders(env,scope);
 const rows=await all(env,"SELECT id,awb,brand,reason,lang,status,action,created,updated,resolved,reminder,replies,takeover,phase FROM conversations WHERE scope=? ORDER BY updated DESC LIMIT 2200",scope);
 const contacted=rows.filter(r=>r.status!=="closed"),resolved=contacted.filter(r=>["resolved","opted_out"].includes(r.status)),rescued=resolved.filter(r=>["reattempt","address_update","prepaid"].includes(r.action));
 const ds=resolved.filter(r=>r.resolved).map(r=>Math.max(0,(r.resolved-r.created)/60)).sort((a,b)=>a-b);const mid=Math.floor(ds.length/2),median=ds.length?(ds.length%2?ds[mid]:(ds[mid-1]+ds[mid])/2):null;
 const p=await first(env,"SELECT * FROM polling WHERE scope=?",scope);
 const poll={running:!!(p?.running_until>now()),last_sync:p?.last_sync||null,error:p?.error||null,imported:p?.imported||0};
 return {conversations:rows,metrics:{contacted:contacted.length,resolved:resolved.length,rescued:rescued.length,rescued_pct:contacted.length?Math.round(1000*rescued.length/contacted.length)/10:0,median_minutes:median===null?null:Math.round(median*10)/10,needs_review:rows.filter(r=>r.status==="needs_review").length,estimated_ai_cost_inr:0,cost_per_rescue_inr:rescued.length?0:null},poll};
}
async function parseBody(req){const length=Number(req.headers.get("Content-Length")||0);assert(length<16000,413,"Request too large");let raw;try{raw=await req.text();assert(raw.length<16000,413,"Request too large");return JSON.parse(raw||"{}")}catch(e){if(e instanceof ApiError)throw e;throw new ApiError(400,"Invalid JSON")}}
function customerText(body){assert(typeof body.text==="string"&&body.text.length>=1&&body.text.length<=2500,422,"Message length must be 1–2500 characters");return body.text}
function msgResponse(messages){return {messages:messages.map(text=>({text}))}}
function asset(name,headers={}){const content=ASSETS[name];assert(content!==undefined,404,"Not found");return new Response(content,{headers:{"Content-Type":name.endsWith(".html")?"text/html; charset=utf-8":name.endsWith(".js")?"text/javascript; charset=utf-8":"text/css; charset=utf-8","Cache-Control":name.endsWith(".html")?"no-store":"public, max-age=300","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",...headers}})}
async function route(req,env,ctx,sessionId){
 const path=new URL(req.url).pathname,method=req.method,scope=scopeOf(env,{id:sessionId}),idmatch=path.match(/^\/api\/ops\/conversations\/([^/]+)(?:\/([^/]+))?$/);
 if(method==="GET"&&path==="/")return asset("index.html");
 if(method==="GET"&&/^\/chat\/[0-9a-f-]+$/.test(path))return asset("chat.html");
 if(method==="GET"&&path.startsWith("/static/"))return asset(path.slice(8));
 if(method==="GET"&&path==="/health")return json({status:"ok",mode:env.TMS_API_KEY?"live":"demo",evaluation:String(env.ENABLE_EVAL).toLowerCase()==="true",storage:"persistent"});
 if(method==="GET"&&path==="/api/config")return json({mode:env.TMS_API_KEY?"live":"demo",ops_auth:!!env.TMS_API_KEY,eval_enabled:String(env.ENABLE_EVAL).toLowerCase()==="true"});
 if(path.startsWith("/api/eval/")){
  assert(String(env.ENABLE_EVAL).toLowerCase()==="true",404,"Evaluation endpoints disabled");
  if(method==="POST"&&path==="/api/eval/conversations"){
   const body=await parseBody(req);assert(typeof body.tms_api_key==="string"&&body.tms_api_key.length>0&&body.tms_api_key.length<=512,422,"Sandbox key required");
   const {row,replies}=await start(env,"eval",body.tms_api_key,body.awb);return json({conversation_id:row.id,...msgResponse(replies)});
  }
  const m=path.match(/^\/api\/eval\/conversations\/([^/]+)\/messages$/);
  if(m&&method==="POST"){await scopeRow(env,m[1],"eval");return json(msgResponse(await handle(env,m[1],customerText(await parseBody(req)))))}
  throw new ApiError(404,"Not found");
 }
 if(path.startsWith("/api/ops/")){
  opsAuth(req,env);
  if(method==="GET"&&path==="/api/ops/conversations"){
   if(scope==="ops")ctx?.waitUntil(pollPage(env));
   return json(await opsList(env,scope));
  }
  if(method==="POST"&&path==="/api/ops/start"){const body=await parseBody(req),{row,replies}=await start(env,scope,env.TMS_API_KEY||scope,body.awb);return json({conversation_id:row.id,...msgResponse(replies)})}
  if(method==="POST"&&path==="/api/ops/sync"){if(scope==="ops")ctx?.waitUntil(pollPage(env,true));return json(scope==="ops"?{running:true}:{demo:true})}
  if(method==="POST"&&path==="/api/ops/demo-reset"){
   assert(scope.startsWith("demo:"),403,"Only in demo mode");
   await env.DB.batch([db(env,"DELETE FROM messages WHERE conversation IN(SELECT id FROM conversations WHERE scope=?)",scope),db(env,"DELETE FROM events WHERE conversation IN(SELECT id FROM conversations WHERE scope=?)",scope),db(env,"DELETE FROM operations WHERE conversation IN(SELECT id FROM conversations WHERE scope=?)",scope),db(env,"DELETE FROM conversations WHERE scope=?",scope),db(env,"DELETE FROM optouts WHERE tenant=?",await digest(scope))]);await seed(env,scope);return json({ok:true})
  }
  if(idmatch){
   const [,id,action]=idmatch;const row=await scopeRow(env,id,scope);
   if(method==="GET"&&!action)return json({conversation:publicRow(row),messages:await transcript(env,id),timeline:await timeline(env,id)});
   if(method==="POST"&&action==="takeover"){
    const body=await parseBody(req);return locked(env,id,async()=>{const r=await scopeRow(env,id,scope);
     assert(!["opted_out","resolved","closed"].includes(r.status),409,"Conversation is closed.");assert(r.phase!=="pending",409,"Write outcome uncertain; use Retry verified operation.");
     const active=body.active!==false;await update(env,id,{takeover:active?1:0,status:active?"human":"waiting"});await addEvent(env,id,active?"takeover":"returned_to_agent","Operator action");return json({takeover:active})});
   }
   if(method==="POST"&&action==="message"){
    const text=customerText(await parseBody(req));return locked(env,id,async()=>{const r=await scopeRow(env,id,scope);assert(r.status==="human"&&r.takeover,409,"Take over the conversation first.");assert(!forbidden(normalize(text)),422,"Do not promise discounts or refunds");
     assert(!/\b(?:address|pincode|landmark|flat|house|phone|otp)\b|\d{6,}|@/i.test(text),422,"Do not enter personal details in operator messages.");await addMessage(env,id,"operator",text);await addEvent(env,id,"operator_message","Operator replied");return json(msgResponse([text]))});
   }
   if(method==="POST"&&action==="retry")return locked(env,id,async()=>{
    const r=await scopeRow(env,id,scope);assert(r.phase==="pending"&&r.draft.action,409,"No uncertain operation to retry");
    const {action,...payload}=r.draft;
    if(action==="opt_out"){
     const token=await digest(r.tenant+r.ndr+action+stable(payload));
     if(!r.scope.startsWith("demo:"))await tmsRequest(env,await unseal(env,r.encrypted_key),"POST","/v1/shipments/"+encodeURIComponent(r.awb)+"/opt-out",payload,token);
     await run(env,"UPDATE operations SET status='succeeded' WHERE id=?",token);await update(env,id,{phase:"done",draft:{}});await addEvent(env,id,"write_succeeded","opt_out");return json({messages:[]});
    }return json(msgResponse(await commit(env,r,action,payload)));
   });
  }
  throw new ApiError(404,"Not found");
 }
 const chat=path.match(/^\/api\/chat\/([^/]+)(?:\/(messages))?$/);
 if(chat){
  const [,id,action]=chat;let row=await chatRow(env,id);
  if(method==="GET"&&!action){await reminders(env,row.scope);row=await chatRow(env,id);return json({id,brand:row.brand,awb:row.awb,status:row.status,language:row.lang,messages:await transcript(env,id)})}
  if(method==="POST"&&action==="messages")return json(msgResponse(await handle(env,id,customerText(await parseBody(req)))));
 }
 throw new ApiError(404,"Not found");
}
export {begin,handle,rowById,transcript,timeline,dateSlot,parts,validDate,reminders,unseal};
export default {async fetch(req,env,ctx){
 const s=session(req);let response;
 try{response=await route(req,env,ctx,s.id)}catch(e){response=json({detail:e instanceof ApiError?e.message:"The service could not complete this request. Please retry."},e instanceof ApiError?e.status:500)}
 if(s.fresh){const h=new Headers(response.headers);h.append("Set-Cookie","ndr_demo="+s.id+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000");response=new Response(response.body,{status:response.status,headers:h})}
 return response;
}};
