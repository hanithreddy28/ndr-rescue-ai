# NDR Rescue

A small, privacy-first delivery recovery application for Dellivery's India AI Open pilot. It receives failed-delivery events, starts a multilingual chat, collects a customer's decision, checks it against delivery policy, and records the confirmed outcome in the TMS.

## Run the offline demo (no API key needed)

Requirements: Python 3.11 or 3.12 and a terminal. Open this project folder.

```bash
python -m venv .venv
```

Windows: ` .venv\Scripts\activate `

macOS/Linux: `source .venv/bin/activate`

```bash
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Open http://127.0.0.1:8000. Select a shipment and click **Open customer chat**. Reply in English, Hinglish, Hindi or Tamil. Confirm the proposed outcome, then return to the operations timeline. The demo uses six synthetic shipments, displays its demo mode explicitly, and does not affect the external sandbox. Click **Reset demo** to run it again.

Try:
- Unreachable: "Please deliver Monday morning" (choose a valid day within the next three days), then "Yes, correct".
- Wrong address: "Flat 22, Example Street, near City Library, pincode 560038", followed by "Yes".
- Refused: "I never ordered this. Cancel it", followed by "Yes".
- COD: "Can I pay online?", followed by "Yes".
- Opt-out: "STOP", then send another message; the bot stays silent.
- Operations: take over a conversation, send a support message, return to AI.
- No response: by default, one reminder after ten minutes, then human handoff after another ten minutes.

## Connect the real sandbox

The TMS documentation is at https://d2fx6o52qv8n2b.cloudfront.net/.

Create an isolated sandbox tenant locally:

```bash
python scripts/create_tenant.py
```

The script prints a key **locally** on success. Store it securely; never add it to GitHub or paste it into a public chat. If the service returns 500, try again later; avoid creating multiple tenants blindly because an acknowledgement may have been lost.

Set environment variables from `.env.example` in your shell or hosting provider. There is no automatic .env loading. For local testing use either:

PowerShell:
```powershell
$env:TMS_API_KEY="your-sandbox-key"
$env:OPS_TOKEN="a-private-operations-token"
$env:ENABLE_EVAL="true"
uvicorn app.main:app --port 8000
```

macOS/Linux:
```bash
export TMS_API_KEY="your-sandbox-key"
export OPS_TOKEN="a-private-operations-token"
export ENABLE_EVAL=true
uvicorn app.main:app --port 8000
```

The dashboard prompts for the private operations token. The poller reads 50 events at a time and the shared per-key limiter caps requests at 30/minute. The initial import can take several minutes for all 2,000 seeded NDRs. Click Sync shipments, or enter a known AWB.

## Automated evaluator contract

Enable `ENABLE_EVAL=true` for the contest deployment. These two endpoints are separate from dashboard data and use the caller's sandbox API key. Evaluation never uses demo data.

```http
POST /api/eval/conversations
Content-Type: application/json

{"awb":"<sandbox-awb>","tms_api_key":"<sandbox-key>"}
```

Returns:

```json
{"conversation_id":"<id>","messages":[{"text":"..."}]}
```

```http
POST /api/eval/conversations/<id>/messages
Content-Type: application/json

{"text":"Please deliver tomorrow morning"}
```

Returns `{"messages":[{"text":"..."}]}`. The confirmation turn waits for the TMS write to finish. On an ambiguous outcome, it returns an honest failure and persists the operation ID. Repeating confirmation/retry reuses that ID. Delivery dates are evaluated in IST, within today to three days, excluding Sunday.

## Tests

```bash
python -m unittest discover -s tests -v
python scripts/evaluate.py /path/to/dellivery_pack_v1.1.zip
```

The second command reads the provided ZIP in place, does not export the customer's data, and uses an isolated, synthetic TMS and a fixed Monday clock. See [evaluation notes](docs/evaluation.md) for the measured results and limits.

## Deployment

This is a server application, not a static website. Use a Python-capable host. Do not upload just the HTML or deploy to GitHub Pages.

1. Create a **new public GitHub repository** (after the competition brief unlocked), then upload the contents of this folder, preserving the folder paths. Do not upload the pilot pack or local database/secrets.
2. On a Python web hosting service such as Render, connect that repository as a Web Service. Use `pip install -r requirements.txt` as the build command and `uvicorn app.main:app --host 0.0.0.0 --port $PORT --workers 1` as the start command. A sample `render.yaml` and Dockerfile are included.
3. Set `ENABLE_EVAL=true`. To make dashboard sync live, also set `TMS_API_KEY` and a private `OPS_TOKEN`. Do not publish these values. With no dashboard key, the dashboard remains an explicitly labelled offline demo; eval still contacts the real TMS using supplied keys.
4. Mount persistent storage and set `DATA_DIR` to that directory if you need the SQLite journal to survive restarts. If using an ephemeral free hosting tier, know that restarting may remove conversations and operations. Use one worker/instance with SQLite and its per-process limiter.
5. Open your deployment's `/health` and confirm it shows `evaluation: true`. Test customer chat, confirm one real sandbox outcome, and check the returned TMS shipment timeline before submitting the URL and public GitHub repository URL.

If live credentials are not configured, that is not a live dashboard integration. Setup and a successful real tenant test are still required before calling the submission fully verified.

## Design decisions

- FastAPI + vanilla HTML/CSS/JS: no frontend build pipeline, responsive UI.
- SQLite + Fernet: persisted encrypted pending addresses and sandbox keys; redacted operation transcripts. The private key resides alongside the database unless `STORE_KEY` is configured. Protect the data directory.
- Local multilingual NLU: lexical intent rules, date/slot and address parsing, plus character TF-IDF similarity for uncertain wording. A statistical prediction can only ask for confirmation; deterministic validation controls writes. No paid or third-party LLM is required and no customer text is sent to an AI provider.
- No unsupervised promise of refunds/discounts. STOP takes effect locally immediately and invokes TMS opt-out; retries do not send a second confirmation.
- TMS requests use Bearer auth, bounded exponential backoff, a sliding-window limiter, and deterministic idempotency IDs stored before writes.
- Polling is reliable despite webhook drops and is the only inbound event path in this pilot. No real WhatsApp or voice calls; a capability-based browser chat represents the channel.
- Metrics describe **recorded rescue actions**, not successful physical delivery. A production KPI would join courier delivery outcomes and brand RTO records.
- Demo pincode checks are only syntactic/synthetic; real evaluation uses the sandbox serviceability endpoint.
- No external model usage charges. Infrastructure and channel fees are not included in the zero local model-cost estimate.
- Ops transcript is intentionally privacy-limited. A production deployment would add role-based accounts, audit access, retention policies and encrypted customer message transport.

## Layout

```
app/          API, dialogue, private storage, TMS adapter, local NLU
static/       Responsive ops dashboard and customer web chat
docs/         Discovery and verification notes
tests/        Unit, integration-contract and fault tests
scripts/      Sandbox key setup and official conversation replay
```
