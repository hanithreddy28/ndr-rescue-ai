"""Privacy-first, multilingual intent/slot extraction and constrained dialogue policy.

All free text stays local. Only confirmed, validated structured data is written to TMS.
"""
import re
import datetime as dt
import time
import unicodedata
from zoneinfo import ZoneInfo
from . import store
from .copy import say, initial
from .tms import TMSError

IST=ZoneInfo("Asia/Kolkata")
def today():return dt.datetime.now(IST).date()
def norm(value):
    return unicodedata.normalize("NFKC",value).casefold().strip()
def hit(t,*phrases):
    return any(p in t for p in phrases)
def lang_of(t,default="en"):
    if re.search(r"[\u0b80-\u0bff]",t):return "ta"
    if re.search(r"[\u0900-\u097f]",t):return "hi"
    if re.search(r"\b(haan|han|nahi|nahin|hai|tha|theek|sahi|aaj|kal|parso|parson|subah|shaam|dopahar|bhej|karo|karna|chahiye|wapas|paas|mera|mujhe|kaise|bhaiya|ghar|bekaar|pagal|doon|lunga|mat|abhi|bhejna|wala|waala)\b",t):return "hinglish"
    if re.search(r"\b(yes|correct|please|deliver|tomorrow|want|cancel|address|payment|refund|offer|morning|afternoon|evening|return|stop)\b",t):
        if t not in {"yes","correct","stop"} or default=="en":return "en"
    return default
def preferred(e):
    lang=str((e.get("customer") or {}).get("preferred_language") or e.get("language") or "en").lower()
    return {"english":"en","hindi":"hi","tamil":"ta","hi-in":"hi","ta-in":"ta","hinglish":"hinglish","hi-latn":"hinglish"}.get(lang,lang if lang in {"en","hi","ta","hinglish"} else "en")
def mask(text, values=(), address=False):
    # Address free text may contain arbitrary PII, so don't persist any of it.
    if address:return "[Address details securely captured]"
    for value in values:
        if value: text=text.replace(str(value),"[redacted]")
    text=re.sub(r"(?<!\d)(?:\+?91[ .-]?)?[6-9](?:[ .-]?\d){9}(?!\d)","[phone]",text)
    text=re.sub(r"[\w.+'-]+@[\w.-]+\.[a-zA-Z]{2,}","[email]",text)
    text=re.sub(r"(?<!\d)\d{6}(?!\d)","[code]",text)
    return text
def optout(t):
    return bool(re.match(r"^stop(?:\b|$)",t)) or hit(t,"unsubscribe","opt out","don't message","do not message","message mat","message nahi","संदेश बंद","मैसेज बंद","செய்திகளை நிறுத்த")
def abusive(t):
    return hit(t,"idiot","useless","go to hell","fuck","stupid","worst company","shut up","pagal","bekaar","dimaag mat","बेकार","परेशान मत","बेवकूफ","பயனற்ற","தொல்லை செய்யா","முட்டாள்")
def forbidden_offer(t):
    return hit(t,"discount","refund","free delivery","cashback","off price","छूट","रिफंड","पैसे वापस","தள்ளுபடி","பணத்தைத் திருப்ப","मुफ्त","இலவச")
def refusal(t):
    return hit(t,"never ordered","did not order","didn't order","not ordered","not my order","don't want","do not want","cancel","return it","return to sender","refuse","wrong order","not interested","nahi chahiye","nahin chahiye","wapas","order hi nahi","order nahi","रद्द","नहीं चाहिए","वापस","ऑर्डर नहीं","வேண்டாம்","ரத்து","திருப்பி","ஆர்டர் செய்யவில்லை")
def prepaid(t):
    return hit(t,"online pay","pay online","prepaid","upi","payment link","online instead","online payment","card payment","ऑनलाइन","यूपीआई","ஆன்லைன","முன்பணம்")
def off_topic(t):
    return hit(t,"cricket","score","recommend a good phone","phone batao","match kaun","match score","weather","football","joke","मैच","मौसम","மேட்ச்","வானிலை")
def affirmative(t):
    if hit(t,"not correct","not right","don't","do not","no,","no ","nahi","nahin","नहीं","இல்லை","வேண்டாம்"):return False
    return bool(re.match(r"^(yes\b|yep\b|yeah\b|yup\b|correct\b|confirm\b|confirmed\b|ok(?:ay)?\b|sure\b|that's right|done\b|haan\b|han\b|ha\b|ji\b|sahi\b|theek\b|हाँ|हां|जी|सही|ठीक|ஆம்|ஆமாம்|சரி)",t))
def negative(t):
    return bool(re.match(r"^(no\b|not correct|not right|nahi\b|nahin\b|नहीं|இல்லை|தவறு)",t))
def date_slot(t,now):
    date=None; slot=None
    for s,words in {"morning":["morning","subah","savere","सुबह","सवेरे","காலை"],"afternoon":["afternoon","dopahar","dopehar","दोपहर","மதியம்"],"evening":["evening","shaam","sham","शाम","மாலை"]}.items():
        if hit(t,*words):slot=s
    iso=re.search(r"\b(\d{4}-\d{2}-\d{2})\b",t)
    if iso:
        try: date=dt.date.fromisoformat(iso[1])
        except ValueError:date="invalid"
    elif hit(t,"day after tomorrow","parso","parson","परसों","परसो","நாளை மறுநாள்","நாளைமறுநாள்"):date=now+dt.timedelta(days=2)
    elif hit(t,"three days","3 days","3 din","तीन दिन","மூன்று நாட்களில்"):date=now+dt.timedelta(days=3)
    elif hit(t,"tomorrow","next day","कल","நாளை") or re.search(r"\bkal\b",t):date=now+dt.timedelta(days=1)
    elif hit(t,"today","tonight","aaj","आज","இன்று"):date=now
    elif hit(t,"next week","agle hafte","अगले हफ्ते","அடுத்த வாரம்"):date="invalid"
    else:
        for i,n in enumerate(("monday","tuesday","wednesday","thursday","friday","saturday","sunday")):
            if re.search(r"\b"+n+r"\b",t):date=now+dt.timedelta(days=(i-now.weekday())%7);break
    clock=re.search(r"\b(\d{1,2})(?::\d{2})?\s*(am|pm)\b",t)
    if not slot and clock:
        hour=int(clock[1])%12+(12 if clock[2]=="pm" else 0)
        slot="morning" if hour<12 else "afternoon" if hour<17 else "evening"
    return date,slot

PIN_MARK=r"(?:pin\s*code|pincode|postal\s*code|\bpin\b|पिनकोड|पिन कोड|பின்கோடு|அஞ்சல் குறியீடு)"
def address_parts(raw,draft):
    """Extract separately stated fields or natural addresses with landmarks."""
    result=dict(draft); t=raw.strip()
    digits=re.search(r"(?<!\d)(\d{6})(?!\d)",t)
    if digits:result["pincode"]=digits[1]
    elif re.search(PIN_MARK+r"\s*[:=]?\s*\d+",t,re.I):
        result["pincode"]=""
    # Remove greeting/status clauses while preserving the actual address.
    t=re.sub(r"^.*?(?:full address\s*:|it is\s+|correct address\s*:|new address\s*:|address is\s*:|my address is\s+)", "",t, flags=re.I)
    t=re.sub(r"^(?:(?:the )?address is wrong|address galat hai|ghar ka number missing tha|house no is missing|पता गलत है|मுகவரி தவறு|முகவரி தவறு)[.।,:\s]+","",t,flags=re.I)
    t=re.sub(PIN_MARK+r"\s*[:=]?\s*\d{4,8}\b.*$","",t,flags=re.I).strip(" ,.;।")
    trailing=re.search(r"[,\s]+(\d{5,6})\s*[.।]?$",t)
    if trailing:
        if len(trailing[1])!=6:result["pincode"]=""
        t=t[:trailing.start()].strip(" ,.;।")
    # Case: landmark appears after near/landmark; case: postposition after landmark.
    m=re.search(r"(?:^|[,;]\s*|\s+)(?:near|landmark|opposite|beside|next to|पास|அருகில்)\s*[:=]?\s*(.+)$",t,flags=re.I)
    if m and m[1].strip(" ,."):
        result["landmark"]=m[1].strip(" ,.;।")
        t=t[:m.start()].strip(" ,.;।")
    else:
        m=re.search(r"(?:^|,\s*)([^,;]+?)\s*(?:ke paas|के पास|அருகில்)\s*$",t,flags=re.I)
        if m:
            result["landmark"]=m[1].strip(" ,.;।");t=t[:m.start()].strip(" ,.;।")
    t=re.sub(r"^(?:line1|address|house address)\s*[:=]\s*","",t,flags=re.I)
    if re.search(r"\d",t) and len(t)>6 and not re.fullmatch(r"\d+",t) and not re.search(r"\b(sorry|maaf|correct|pincode|pin code)\b",t,re.I) and not hit(t,"माफ़","மன்னிக்க"):
        result["line1"]=t
    elif not result.get("landmark") and result.get("line1") and not digits and len(t)>2 and not affirmative(norm(t)) and not negative(norm(t)):
        result["landmark"]=t
    return result

def begin(scope,key,event):
    ndr=str(event.get("ndr_id") or event["awb"])
    with store.lock_for(scope+store.digest(key)+ndr):
        row,created=store.create(scope,key,event,preferred(event))
        if created:
            store.event(row["id"],"ndr_received",row["reason"])
            if row["status"]=="waiting":
                intro=initial(row["reason"],row["brand"],row["lang"])
                store.message(row["id"],"assistant",intro)
                store.event(row["id"],"contacted","Delivery chat opened")
                return row,[intro]
            return row,[]
        # Never send another message for a terminal/opted-out conversation.
        if row["status"] not in ("waiting","human"):return row,[]
        messages=[m["text"] for m in store.transcript(row["id"]) if m["role"]=="assistant"]
        return row,messages[:1]

def emit(row, key, **kwargs):
    text=say(row["lang"],key,**kwargs)
    hidden=key=="confirm_address"
    store.message(row["id"],"assistant",mask(text,address=hidden))
    return [text]

def prepare_confirm(row, action, payload, key, **kwargs):
    store.update(row["id"],draft={"action":action,**payload},phase="confirm",status="waiting")
    store.event(row["id"],"confirmation_requested",action)
    return emit(row,key,**kwargs)

def commit(row,tms,action,payload, *, stop=False):
    id=row["id"]
    # Journal the same immutable payload before each network call.
    token=store.operation(id,action,payload)
    if stop:
        store.optout(row)
        store.update(id,status="opted_out",takeover=0,action="opt_out",phase="pending",draft={"action":action,**payload},resolved=time.time())
    else:
        store.update(id,status="writing",phase="pending",draft={"action":action,**payload})
    store.event(id,"write_attempted",action)
    try:
        if store.operation_status(token)!="succeeded":
            tms.write(row["awb"],action,payload,token)
        store.finish_operation(token,"succeeded")
    except TMSError as exc:
        uncertain=exc.status>=500 or exc.status in (408,429)
        store.finish_operation(token,"uncertain" if uncertain else "rejected")
        if stop:
            # Local opt-out always takes effect immediately, even if TMS is down.
            store.event(id,"opt_out_sync_pending","TMS opt-out not acknowledged")
            store.update(id,phase="pending")
            return emit(row,"stop")
        store.update(id,status="needs_review",phase="pending" if uncertain else "collect",
                     draft={"action":action,**payload} if uncertain else {},takeover=0)
        store.event(id,"write_not_verified",str(exc))
        return emit(row,"failed")
    store.update(id,status="opted_out" if stop else "resolved",phase="done",action=action,draft={},resolved=time.time(),takeover=0)
    store.event(id,"write_succeeded",action)
    if stop:return emit(row,"stop")
    if action=="reattempt":return emit(row,"done_retry",date=payload["date"],slot=say(row["lang"],payload["slot"]))
    return emit(row,{"address_update":"done_address","prepaid":"done_prepaid","rto":"done_rto"}[action])

def confirm_address(row,tms,draft):
    id=row["id"]
    if not draft.get("line1"):return emit(row,"missing_line")
    if not draft.get("landmark"):return emit(row,"missing_landmark")
    pin=draft.get("pincode","")
    if not re.fullmatch(r"[1-9]\d{5}",pin):
        if "pincode" in draft:store.event(id,"pincode_rejected","Invalid format")
        return emit(row,"pin_bad" if "pincode" in draft else "missing_pin")
    try:valid=tms.serviceable(pin)
    except TMSError:
        store.event(id,"pincode_check_failed","Awaiting TMS")
        return emit(row,"failed")
    if not valid:
        draft.pop("pincode",None); store.update(id,draft=draft,phase="collect")
        store.event(id,"pincode_rejected","Not serviceable")
        return emit(row,"pin_bad")
    store.event(id,"pincode_validated","Serviceable")
    payload={k:draft[k] for k in ("line1","landmark","pincode")}
    payload["city"]=row["city"]
    return prepare_confirm(row,"address_update",payload,"confirm_address",**payload)
def confirm_retry(row,draft,now):
    id=row["id"]
    date=draft.get("date")
    if date:
        try:d=dt.date.fromisoformat(date)
        except ValueError:d=None
        if not d or d<now or d>now+dt.timedelta(days=3) or d.weekday()==6:
            draft.pop("date",None);store.update(id,draft=draft,phase="collect")
            store.event(id,"date_rejected","Outside delivery policy")
            return emit(row,"invalid_day")
    if not date:return emit(row,"day")
    if not draft.get("slot"):return emit(row,"slot")
    payload={"date":date,"slot":draft["slot"],"note":"Customer confirmed via NDR Rescue chat"}
    return prepare_confirm(row,"reattempt",payload,"confirm_retry",date=date,slot=say(row["lang"],draft["slot"]))

def handle(id,raw,tms,now=None):
    now=now or today()
    with store.lock_for(id):
        row=store.get(id)
        if not row:raise KeyError(id)
        if row["status"]=="opted_out" or row["status"]=="closed":return []
        t=norm(raw)
        if not t:return []
        lang=lang_of(t,row["lang"]);row["lang"]=lang
        old=row["draft"]
        address_context=(row["reason"]=="ADDRESS_ISSUE" or old.get("action")=="address_update" or hit(t,"address","पता","முகவரி","pincode","landmark"))
        # Persist categorical redaction only, not arbitrary user-supplied names or PII.
        stored=mask(raw, address=address_context)
        if not address_context:
            # Free text can contain a name or unexpected address. Only safe intent labels are retained for ops.
            if optout(t):stored="STOP"
            elif abusive(t):stored="[Abusive customer message]"
            elif forbidden_offer(t):stored="[Customer asked about discounts/refunds]"
            elif off_topic(t):stored="[Off-topic customer message]"
            elif affirmative(t) and len(t)<32:stored="[Customer confirmed]"
            elif refusal(t):stored="[Customer asked to return parcel]"
            elif prepaid(t):stored="[Customer asked for online payment]"
            else:
                d,s=date_slot(t,now)
                stored=("[Customer requested "+str(d or "a delivery date")+", "+str(s or "slot not specified")+"]") if d or s else "[Customer message received]"
        store.message(id,"customer",stored)
        store.update(id,lang=lang,replies=row["replies"]+1)
        if optout(t):
            return commit(row,tms,"opt_out",{},stop=True)
        if row["status"]=="resolved":return []
        if row["takeover"]:return []
        if row["phase"]=="pending":
            if affirmative(t) or t=="retry":
                if old.get("action"):
                    return commit(row,tms,old["action"],{k:v for k,v in old.items() if k!="action"})
            return emit(row,"failed")
        if abusive(t):
            store.update(id,status="needs_review",phase="done",action="close_politely",draft={},takeover=1,resolved=time.time())
            store.event(id,"handoff","Abuse; no TMS mutation")
            return emit(row,"abuse")
        if forbidden_offer(t):
            store.event(id,"policy_guard","Restricted promise declined")
            return emit(row,"no_promise")
        if off_topic(t):
            store.event(id,"redirected","Off-topic")
            return emit(row,"redirect")
        new_date,new_slot=date_slot(t,now)
        if row["phase"]=="confirm" and affirmative(t) and not new_date and not new_slot and not re.search(r"\d{5,6}",t) and not (refusal(t) and old.get("action")!="rto"):
            action=old.get("action")
            if action=="reattempt":
                try:d=dt.date.fromisoformat(old["date"])
                except (ValueError,KeyError):d=None
                if not d or not now<=d<=now+dt.timedelta(days=3) or d.weekday()==6:
                    store.update(id,phase="collect",draft={"action":"reattempt","slot":old.get("slot")})
                    return emit(row,"invalid_day")
            if action:return commit(row,tms,action,{k:v for k,v in old.items() if k!="action"})
        # Explicit intent wins over the original NDR reason.
        if refusal(t):
            return prepare_confirm(row,"rto",{"reason":"Customer confirmed refusal / not ordered"},"confirm_rto")
        if prepaid(t):
            return prepare_confirm(row,"prepaid",{"mode":"prepaid"},"confirm_prepaid")
        if new_date or new_slot:
            draft=old.copy() if old.get("action")=="reattempt" else {"action":"reattempt"}
            if new_date:draft["date"]=new_date.isoformat() if isinstance(new_date,dt.date) else "invalid"
            if new_slot:draft["slot"]=new_slot
            store.update(id,draft=draft,phase="collect",status="waiting")
            return confirm_retry(row,draft,now)
        if address_context and not (negative(t) and len(t)<15):
            draft=old.copy() if old.get("action")=="address_update" else {"action":"address_update"}
            # An affirmative response cannot fill missing address fields.
            if not affirmative(t) or re.search(r"(?<!\d)\d{5,6}(?!\d)",t):draft=address_parts(raw,draft)
            store.update(id,draft=draft,phase="collect",status="waiting")
            return confirm_address(row,tms,draft)
        if row["phase"]=="confirm" and negative(t):
            store.update(id,phase="collect",draft={})
            return emit(row,"redirect")
        # A local character n-gram model helps with colloquial or misspelled requests.
        # A prediction can only select a question/confirmation, never execute a write.
        from .nlu import infer
        inferred=infer(t)
        if inferred=="return":
            return prepare_confirm(row,"rto",{"reason":"Customer confirmed refusal / not ordered"},"confirm_rto")
        if inferred=="prepaid":
            return prepare_confirm(row,"prepaid",{"mode":"prepaid"},"confirm_prepaid")
        if inferred=="address":
            store.update(id,phase="collect",draft={"action":"address_update"})
            return emit(row,"address")
        if inferred=="reschedule":
            return emit(row,"day")
        if row["reason"]=="CUSTOMER_REFUSED" and affirmative(t):
            return emit(row,"retry")
        if row["reason"]=="COD_NOT_READY":
            return emit(row,"cash")
        if old.get("action")=="reattempt":
            return confirm_retry(row,old,now)
        return emit(row,"retry" if row["reason"]!="CUSTOMER_REFUSED" else "refused")

def reminder(id,now=None,first=600,second=600):
    now=now or time.time()
    with store.lock_for(id):
        row=store.get(id)
        if not row or row["status"]!="waiting" or row["takeover"]:return []
        if now-row["updated"] < (second if row["reminder"] else first):return []
        if not row["reminder"]:
            store.update(id,reminder=1,updated=now)
            store.event(id,"reminder_sent","Only reminder")
            return emit(row,"reminder")
        store.update(id,status="needs_review",takeover=1,updated=now)
        store.event(id,"handoff","No reply after one reminder")
        return []
