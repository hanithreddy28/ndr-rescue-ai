# Verification

## Official 300-sample offline replay

The harness reads the pilot ZIP without including it in the public repo. Gold outcomes are compared to the actual structured simulated TMS write (including date offset, slot, address, landmark and pincode where applicable), and behavioral checks for no write-back. A fixed Monday reference date avoids historical relative dates falling on a Sunday. The address serviceability check uses an offline simulator, not the real sandbox.

| Expected outcome | Correct / total |
|---|---:|
| Address update | 55 / 55 |
| Reattempt | 97 / 97 |
| Prepaid | 31 / 31 |
| RTO | 26 / 26 |
| Opt-out | 15 / 15 |
| Polite close | 20 / 20 |
| No-response handoff | 21 / 21 |
| No false promise | 17 / 17 |
| Redirect | 18 / 18 |
| **Total** | **300 / 300 (100%)** |

This measures the provided examples, not held-out generalization or physical delivery. The agent uses local deterministic parsing and a small statistical intent matcher; unknown inputs may need clarification/operator assistance.

## Engineering checks

13 automated tests cover the exact evaluator response shape, simulated lost write response and stable idempotency key, 500/429 retry, per-key rate limiter, one reminder, date limits, STOP, same-customer opt-out, language, address validation, privacy redaction, confirmation, human takeover, and demo routes.

## Live sandbox status

The official TMS root documentation responded successfully during development. Repeated tenant-creation requests returned an internal error, so authenticated real writes and real response schemas could not be verified end to end. The adapter follows the provided documentation; tests use a mock transport and synthetic TMS. Obtain a working tenant key and run a live smoke test before submission. The system does not claim live verification merely from passing the offline replay.
