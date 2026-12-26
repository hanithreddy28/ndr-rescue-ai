# Discovery — Dellivery NDR rescue pilot

**Client:** Last-mile operations · **Scope:** five-day FDE placement

## Users and current state

The 40-person Gurugram NDR desk calls customers from a spreadsheet following failed first delivery attempts. The desk reaches roughly 35% of customers; late contact allows the shipment to enter the courier's return flow. About 18% of COD first attempts fail, and a return costs the brand INR 150–200 in freight. Ops lead Ritu needs a reliable exception queue and measurable recovery; the TMS engineer needs duplicate-safe writes; desk agents need visibility and takeover; customers need accessible, respectful communication in their language.

## Pilot scope and non-scope

Use the sandbox NDR feed (poll every two minutes, 50 per page, within 30 requests/minute/key). Start a browser-based delivery chat, identify the reason, gather only needed fields, repeat the proposed outcome, require acknowledgement, then validate and write to the TMS. Support English, Roman Hindi/Hinglish, Hindi and Tamil scripts. Scope: reattempt (today to +3 IST days; no Sunday; three slots), corrected address (house/flat number, landmark, city, serviceable pincode), prepaid request, refusal/RTO, immediate STOP opt-out, and one reminder followed by operator review. Desk sees redacted conversation summaries, timelines, status and metrics, and can pause/resume automation or reply manually.

Out of scope: real WhatsApp/Twilio delivery, actual payment collection, discounts/refunds, guaranteed delivery times, real customer use, production authentication/retention and multi-worker scale. Never mark an outcome successful before verified acceptance; confirmation does not guarantee physical delivery.

## Measures and acceptance

| Metric | Definition | Pilot target |
|---|---|---|
| First contact latency | First chat contact minus failed attempt timestamp | Within 30 min |
| RTO rate | Returned shipments / pilot shipments | 31% baseline → below 24% in 4 weeks |
| Reattempt success | Delivered after reattempt / reattempted shipments | Above 70% |
| Median resolution | Time from first contact to recorded outcome | Under 2 hours |
| Cost per rescued shipment | Channel/model/infra/ops cost / recovered shipments | Explain if over INR 10 |

The demo reports contacted, resolved (including opt-out), rescue actions (reattempt/address/prepaid), rescue actions / contacted, and median recorded resolution. Actual RTO and delivery success require downstream delivery events; do not conflate rescue actions with delivered shipments. Measure API errors, duplicate mutation count (target zero), pincode rejection, opt-outs, human handoffs, language-specific accuracy and false-success rate. Week 1: sample transcripts daily, monitor recovery by reason and brand, investigate mismatches, then compare to the historic/control cohort.

## Risks and mitigations

- Flaky TMS / lost responses: durable operation journal, stable Idempotency-Key, bounded retries, no blind different operation; route uncertain writes to ops.
- Rate limits / pagination: shared per-key sliding window and continuous polling; deduplicate tenant/ndr IDs; measure import lag.
- Wrong or unsafe actions: explicit confirmation, validated dates/slots, serviceability check, guardrails; operators can investigate. Stop automation immediately on abuse or STOP.
- Privacy: no external model prompts, no raw customer names/phones in transcripts, encrypted address drafts and tokens, no sensitive pilot data in public repository.
- Missed contact: web chat models the customer channel; real delivery messaging must later integrate approved opt-in channels.
- Cost / rollout: local model has no per-turn API fee; measure real infrastructure/channel costs with finance.
