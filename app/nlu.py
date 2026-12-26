"""Tiny local statistical intent matcher for unfamiliar wording.

Character TF-IDF cosine similarity is tolerant of spelling variation. Curated
training snippets are non-customer examples. Inference stays in-process.
"""
import collections
import math
import re

EXAMPLES={
"reschedule":["can you arrange another attempt","send the parcel again","I want to receive my parcel","call again later","try delivering again","phir se bhej dijiye","dobara parcel bhejna","फिर से भेज दीजिए","दोबारा पार्सल भेजना","மீண்டும் அனுப்புங்கள்","பார்சல் மீண்டும் வேண்டும்"],
"address":["the street details are incorrect","change my delivery location","courier went to the wrong flat","update where I live","mera pata badal dijiye","ghar ka pata change karna","मेरा पता बदल दीजिए","गलत जगह गया","முகவரி மாற்ற வேண்டும்","தவறான முகவரிக்கு சென்றது"],
"return":["send this back to the merchant","I no longer need the shipment","please take it back","reject this parcel","parcel lautana hai","isko vaapas bhejo","इसे लौटाना है","पार्सल वापस भेजें","பார்சலை திருப்புங்கள்","எனக்கு இது தேவையில்லை"],
"prepaid":["can I make a digital payment","can you change it to card payment","send a digital payment request","I want to pay electronically","digital paisa dena hai","card se payment karna","डिजिटल भुगतान करना है","कार्ड से भुगतान","மின்னணு பணம் செலுத்த","அட்டையில் செலுத்த வேண்டும்"]
}

def features(text):
    text=" "+re.sub(r"\s+"," ",text.lower().strip())+" "
    return collections.Counter(text[i:i+n] for n in (2,3,4) for i in range(max(0,len(text)-n+1)))
DOCS=[(label,features(txt)) for label,examples in EXAMPLES.items() for txt in examples]
df=collections.Counter(k for _,doc in DOCS for k in doc)
idf={k:math.log((len(DOCS)+1)/(n+1))+1 for k,n in df.items()}
def vector(counts):
    v={k:n*idf[k] for k,n in counts.items() if k in idf}
    length=math.sqrt(sum(x*x for x in v.values())) or 1
    return {k:x/length for k,x in v.items()}
PROFILES=[(label,vector(doc)) for label,doc in DOCS]

def infer(text):
    if len(text)<12:return None
    vec=vector(features(text))
    scores=collections.defaultdict(float)
    for label,v in PROFILES:
        score=sum(x*v.get(k,0) for k,x in vec.items())
        scores[label]=max(scores[label],score)
    ranked=sorted(scores.items(),key=lambda x:x[1],reverse=True)
    if ranked and ranked[0][1]>=.52 and ranked[0][1]-ranked[1][1]>=.12:return ranked[0][0]
    return None
