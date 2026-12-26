"use strict";
const $=id=>document.getElementById(id), id=decodeURIComponent(location.pathname.split("/").pop());
let busy=false,seen=0,closed=false;
function append(role,text,at=Date.now()/1000){
 const w=document.createElement("div");w.className="bubble-wrap "+role;
 const b=document.createElement("div");b.className="bubble";b.textContent=text;
 const meta=document.createElement("div");meta.className="message-meta";meta.textContent=(role==="customer"?"You":role==="operator"?"Dellivery team":"Delivery assistant")+" · "+new Date(at*1000).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
 w.append(b,meta);$("messages").append(w);$("messages").scrollTop=$("messages").scrollHeight;
}
function toggle(status){
 closed=["opted_out","closed"].includes(status);
 $("text").disabled=closed;$("send").disabled=closed||busy;$("options").classList.toggle("hidden",closed);
 if(closed)$("text").placeholder="This conversation is closed";
}
function warning(message){$("warning").textContent=message;$("warning").classList.toggle("hidden",!message);}
async function snapshot(){
 const response=await fetch("/api/chat/"+encodeURIComponent(id));if(!response.ok)throw new Error("This chat link is unavailable.");
 const data=await response.json();$("context").textContent=data.brand+" · "+data.awb;toggle(data.status);
 return data;
}
async function refresh(){
 if(busy)return;try{const data=await snapshot();for(let i=seen;i<data.messages.length;i++){const m=data.messages[i];append(m.role,m.text,m.at)}seen=data.messages.length;}catch(e){warning(e.message)}
}
async function send(text){
 if(busy||closed||!text.trim())return;
 busy=true;$("send").disabled=true;$("text").value="";append("customer",text);
 const typing=document.createElement("div");typing.className="typing";typing.textContent="Delivery assistant is checking…";$("messages").append(typing);
 try{
  const response=await fetch("/api/chat/"+encodeURIComponent(id)+"/messages",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text})});
  if(!response.ok)throw new Error("Could not send. Please try again.");
  const data=await response.json();typing.remove();for(const m of data.messages)append("assistant",m.text);
  const snap=await snapshot();seen=snap.messages.length;warning("");
 }catch(e){typing.remove();warning(e.message)}finally{busy=false;$("send").disabled=closed;$("text").focus()}
}
$("form").onsubmit=e=>{e.preventDefault();send($("text").value)};
for(const b of $("options").querySelectorAll("button"))b.onclick=()=>send(b.dataset.reply);
refresh();setInterval(refresh,4000);
