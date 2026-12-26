# NDR Rescue — hosted edition

This is the Cloudflare Worker deployment edition of the original NDR Rescue Python/FastAPI project. It preserves the original vanilla-JavaScript UI, four-language response templates, constrained conversation flow, exact evaluator endpoints, and real fixed-origin TMS adapter. Cloudflare D1 replaces local SQLite for persistent records. The original Python version can still be used locally.

## Source and build

- `worker/index.js`: server routes, encryption, D1 data access, dialogue state machine, retry/idempotency logic, and metrics.
- `worker/copy.json`: four-language response templates.
- `worker/nlu-examples.json`: curated examples for the local TF-IDF intent matcher.
- `static/`: dashboard and customer chat.
- `drizzle/0000_ledger.sql`: D1 schema migration.
- `scripts/build.mjs`: bundles the Worker and embeds frontend files.
- `scripts/test.mjs`: offline route and database tests; optionally replay the supplied conversation JSONL.

Use Node.js 24 for the local tests. First copy `.openai/hosting.example.json` to `.openai/hosting.json` (replace `YOUR_SITE_PROJECT_ID` if deploying to your own Sites project). The public deployment is https://ndr-rescue-delivery.lucentcucumber128.chatgpt.site — it is separate from the Python version. This folder contains the hosted implementation source and does not contain runtime credentials.

Then run:

```sh
npm run build
node scripts/test.mjs
# Optional: provide the extracted official sample_conversations.jsonl, kept outside this repository.
node scripts/test.mjs /path/to/sample_conversations.jsonl
```

The tests use Node SQLite to simulate D1 and a mock TMS for actual evaluator HTTP contract tests. The 300 supplied examples passed with all structured address and retry slot fields checked. They are not hidden tests or live API verification.

## Runtime settings

Bind a D1 database as `DB` and apply the committed migration. The runtime must provide a randomly generated `STORE_SECRET` (never put this in source). Set `ENABLE_EVAL=true` for the required evaluation routes. Set `TMS_API_KEY` and `OPS_TOKEN` privately to enable the live operations inbox.

Without a sandbox key, the public dashboard runs a clearly labelled synthetic demo. Each anonymous browser gets its own cookie-scoped synthetic inbox. The two evaluation routes are isolated from demo data and use their caller's supplied TMS key. The real API adapter uses the documented sandbox endpoint, pagination, per-key database-backed rate limiting, bounded retries, and stable idempotency IDs.

## Exact API

- `POST /api/eval/conversations`: `{"awb":"...","tms_api_key":"..."}` → `{"conversation_id":"...","messages":[{"text":"..."}]}`
- `POST /api/eval/conversations/{id}/messages`: `{"text":"..."}` → `{"messages":[{"text":"..."}]}`

No API key is required for the synthetic demo.
Live TMS verification was completed on 26 December 2026.
Tenant creation succeeded with HTTP 201 after an earlier
HTTP 500 error. The hosted evaluation API successfully
processed a customer confirmation, and the TMS shipment
timeline confirmed REATTEMPT_SCHEDULED for 28 December,
morning. Other live action types remain to be verified.

Do not enter real personal or customer information
in the synthetic demo.

## Hosted trade-offs

The Worker receives HTTP requests rather than running a permanent Python process. Its database-backed inbox checks pending reminders and opt-out sync during requests; live feed sync advances one paginated batch as the operations console is opened/refreshed. An always-on unattended scheduling integration would be needed to guarantee reminders and background polling while no one visits. The Python version includes its own background scheduler. Data are durable in D1; however hosting uptime, actual TMS availability, and hidden tests cannot be guaranteed by local tests.

For real deployment verification, obtain a working sandbox tenant, run the evaluation routes, inspect the TMS shipment timeline and verify access in an incognito browser. Do not claim successful live write-back unless confirmed.
