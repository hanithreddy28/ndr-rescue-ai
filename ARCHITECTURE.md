# NDR Rescue — Architecture

## 1. System overview

NDR Rescue connects the Dellivery sandbox to a multilingual customer conversation workflow and an operations console. The assistant gathers a structured outcome, validates it, asks the customer to confirm, and records the result in the TMS.

```mermaid
flowchart TD
    TMS["Dellivery TMS sandbox"]
    POLL["NDR polling · paginated"]
    API["FastAPI application"]
    EVAL["Automated evaluation endpoints"]
    CHAT["Customer browser chat"]
    OPS["Operations dashboard"]
    AGENT["Dialogue policy + local multilingual NLU"]
    VALIDATE["Validation + confirmation"]
    STORE[("SQLite database")]
    WRITE["Idempotent TMS client"]
    SCHED["Reminder and opt-out scheduler"]

    TMS --> POLL --> API
    EVAL --> API
    CHAT <---> API
    OPS <---> API
    API <---> AGENT
    AGENT --> VALIDATE --> WRITE
    WRITE <---> TMS
    API <---> STORE
    AGENT <---> STORE
    SCHED <---> STORE
    SCHED --> WRITE
```

**Stack:** Python 3.11/3.12, FastAPI, Uvicorn, HTTPX, SQLite, Fernet encryption, and vanilla HTML/CSS/JavaScript. The local NLU combines multilingual lexical and slot extraction with a character TF-IDF intent matcher. No external language-model provider receives customer messages.

## 2. Request and event flow

1. In live mode, a background task polls the NDR feed, follows pagination, and imports each event once per tenant and conversation scope. In demo mode, six synthetic events are seeded instead.
2. Each event starts a chat specific to its failure reason and the customer's preferred language. The customer can switch languages when replying.
3. The agent extracts intent, date, time slot or address fields. It steers unrelated questions back to the parcel, declines requests for unauthorised promises and recognises opt-out.
4. Valid data is summarised for explicit confirmation. Delivery dates must be between today and three days ahead in IST and cannot fall on Sunday. Address changes require a nearby landmark and a serviceable six-digit pincode.
5. A confirmed action creates a journal entry with a deterministic idempotency key. The TMS client retries transient errors with the same key, so a lost response cannot create a separate reschedule.
6. After confirmed success, the app records the outcome and sends the appropriate acknowledgement. If a result is uncertain, it retains the operation and flags it for review rather than reporting success.
7. The dashboard presents redacted conversation records, the timeline, filters and aggregate recovery metrics. An operator can temporarily suspend automation and reply manually.

After ten minutes without a reply (configurable), the scheduler issues a single reminder. If there is still no response after another interval, it routes the conversation to operations.

STOP immediately suppresses further messages locally and requests opt-out in the TMS. A failed opt-out sync is retried using the same operation key without sending another customer message.

## 3. Application modules

| File | Responsibility |
|---|---|
| `app/main.py` | HTTP endpoints, lifecycle tasks, polling, dashboard metrics and operations access |
| `app/agent.py` | Intent and slot extraction, state transitions, confirmation, safety rules |
| `app/nlu.py` | Local character n-gram TF-IDF intent matching for unfamiliar wording |
| `app/copy.py` | Response templates in English, Hinglish, Hindi and Tamil |
| `app/tms.py` | HTTP client, rate limits, retries, idempotent writes and offline adapter |
| `app/store.py` | SQLite persistence, encrypted fields, operation journal, event history |
| `static/` | Responsive operations console and customer chat |
| `scripts/evaluate.py` | Offline replay of the 300 supplied sample conversations |
| `tests/test_app.py` | API contract, agent, safety and simulated API fault tests |

## 4. Data model

Runtime state is stored in SQLite under `DATA_DIR` (default: `.data/`). The database, keys and temporary tenant responses must not be included in the public repository.

```mermaid
erDiagram
    CONVERSATIONS ||--o{ MESSAGES : contains
    CONVERSATIONS ||--o{ EVENTS : records
    CONVERSATIONS ||--o{ OPERATIONS : journals
    CONVERSATIONS }o--o| OPTOUTS : checks

    CONVERSATIONS {
        text id PK
        text scope
        text tenant
        text ndr
        text awb
        text brand
        text reason
        text lang
        text status
        text phase
        text draft
        text encrypted_key
        text customer_hash
        real created
        real updated
        real resolved
    }
    MESSAGES {
        integer seq PK
        text conversation
        text role
        text text
        real at
    }
    EVENTS {
        integer seq PK
        text conversation
        text kind
        text detail
        real at
    }
    OPERATIONS {
        text id PK
        text conversation
        text action
        text payload
        text status
        real at
    }
    OPTOUTS {
        text tenant PK
        text customer_hash PK
    }
```

- **Conversations:** one logical record per scope, tenant hash and NDR ID. The draft and API key are encrypted.
- **Messages:** privacy-limited transcripts with role, safe text and timestamp.
- **Events:** lifecycle and audit events, with no full customer address in the event detail.
- **Operations:** encrypted structured write payload, status and stable operation ID.
- **Opt-outs:** customer hash and tenant identify suppression records without retaining a raw phone number.

The customer-facing chat uses an unguessable conversation link. Live operations access requires `OPS_TOKEN`. Demo and evaluator conversations use separate scopes so they do not appear in the live operations inbox.

## 5. Conversation state

```mermaid
stateDiagram-v2
    [*] --> Waiting
    Waiting --> Confirming: Valid outcome gathered
    Confirming --> Waiting: Customer requests changes
    Confirming --> Writing: Explicit confirmation
    Writing --> Resolved: TMS acknowledges
    Writing --> NeedsReview: Error or uncertain result
    NeedsReview --> Writing: Retry identical operation
    Waiting --> Human: Manual takeover or no reply
    Human --> Waiting: Return to automation
    Waiting --> OptedOut: STOP
    Confirming --> OptedOut: STOP
    Human --> OptedOut: STOP
    Resolved --> OptedOut: STOP
    OptedOut --> [*]
```

Supported write actions are reattempt, address update, prepaid payment request, refusal/RTO and opt-out. A recorded reattempt is not a guarantee of successful physical delivery.

## 6. External interfaces

The application preserves the evaluation contract required by the problem statement:

| Method | Path | Request |
|---|---|---|
| POST | `/api/eval/conversations` | `{"awb": "...", "tms_api_key": "..."}` |
| POST | `/api/eval/conversations/{id}/messages` | `{"text": "..."}` |

The first returns a conversation ID and messages; the second returns assistant messages after any required write-back attempt. These endpoints require `ENABLE_EVAL=true` and use the evaluator's provided sandbox key rather than demo shipments.

The TMS adapter follows the documented Bearer-authenticated NDR, shipment, pincode, reattempt, address, payment-mode, RTO and opt-out endpoints. It uses a 30-request-per-minute, per-key sliding-window limit and bounded backoff on transient failures.

## 7. Design trade-offs

| Decision | Benefit | Trade-off |
|---|---|---|
| Polling instead of webhook-first ingestion | Avoids losing events when webhook delivery fails | Initial import and polling consume API quota |
| Local NLU with constrained dialogue | No external model API required; privacy and predictable business rules | Unfamiliar phrasing can need clarification or operator intervention |
| Confirmation before mutation | Reduces accidental reschedules and unwanted returns | Adds an extra turn |
| Stable operation journal | Supports idempotent retries and honest uncertain outcomes | Requires durable storage to survive restarts |
| SQLite and one server worker | Simple, inexpensive pilot deployment | Not intended for distributed multi-instance operation |
| Web chat instead of live WhatsApp | Demonstrates workflow without a messaging account | Does not prove real-world customer contact or channel delivery |
| Redacted ops view | Limits exposure of customer details | Less free-text context for operators |
| Demo mode | Reproducible testing without keys | Synthetic writes do not establish live TMS behavior |

For a production rollout, use a shared database and rate limiter, durable background jobs, appropriate messaging consent, role-based access, encrypted message transport, retention policies and courier delivery-event reconciliation.

## 8. Verification and current limitations

- Supplied offline dataset: 300/300 expected outcomes passed in the sample replay, using a fixed Monday reference date and a synthetic serviceability check.
- Automated engineering tests: 13/13 passed, including duplicate prevention, simulated response loss, date checks, language handling, STOP and evaluator response shapes.
- Local Windows test: dashboard launched successfully, and a sample reattempt moved to Resolved after confirmation.
- Live TMS: the public sandbox documentation returned HTTP 200, but the tenant-creation endpoint returned HTTP 500 during testing. An authenticated end-to-end write has not yet been verified.
- Hosted deployment: not yet verified. A deployment should keep the evaluation flag enabled, use a stable public URL, and protect its runtime data. It must remain available for the competition's required period.

These tests demonstrate the implemented workflow and its behavior on the supplied examples. They do not establish hidden-test accuracy, real TMS availability or actual delivery success.
