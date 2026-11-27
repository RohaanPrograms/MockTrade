# Testing

Three levels of tests, all automated except the browser walkthrough.

```bash
npm test          # 77 unit and component tests across the packages
npm run test:e2e  # 34 end-to-end checks against a running copy of the whole system
```

## 1. Unit and component tests (`npm test`)

Each package tests itself with Node's built-in test runner (`node --test`); no test framework needed.
HTTP-level tests start the service's Express app on a random port and use fake neighbours (fake
registries, fake S2/S4 servers, a fake Alpha Vantage), so every failure mode can be staged.

| Package | Tests | What they check |
|---|---|---|
| `shared-lib` | 18 | Token signing and verification (tampering, wrong key, `alg: none`, HS256 key confusion, expiry); registry client failover case A (down, hung), case B ("not found" falls back), URL cache, primary-down memory, heartbeat re-registration, fast retry of a failed registration, per-instance deregistration, retry with a fresh lookup |
| `registry` | 10 | Service key on writes; register, look up, search; validation; read-time 30 s expiry; heartbeat re-creates entries after a restart; instance tracking (rolling update, one crashed instance); warm-up flag; SSE change events |
| `s1-account` | 6 | Salted scrypt hashes; registration rules; login success and the single "incorrect" message; throttling after repeated failures; token-protected routes |
| `s2-stock` | 14 | Seeded and stale prices; cache use; longer wait for people viewing a stock; last-known fallback; Alpha Vantage limit handling; soft deadline with background refill; unknown-ticker memory; 5-per-minute limit; search; adapter parsing of real response shapes; data-integrity check; HTTP routes |
| `s3-trading` | 9 | Token required; price from S2 then atomic call to S4 with user ID, request ID and service key; input validation; S2 missing or slow; unknown ticker; S4 rejections; S4 missing ("nothing changed"); S4 slow ("outcome unknown, safe to retry") |
| `s4-portfolio` | 11 | Against real PostgreSQL in a throw-away schema: starting balance and reset; buy and sell accounting (average cost, realized P/L); insufficient funds or shares change nothing; idempotent retries; request ID reuse refused; 10 simultaneous buys cannot overspend; 5 copies of one request execute once; data survives a restart; user isolation; service key; S2 failure |
| `s5-analytics` | 5 | Total P/L and return; realized + unrealized = total; per-holding return and weights; all-cash portfolio; token forwarding and dependency failures |
| `consumer-ui` | 4 | The scale-to-zero wake (`waker.js`): targets from `WAKE_URLS` or Code Engine variables; one ping per component, then waiting until the woken services are registered; coalescing and the one-wake-per-20-s limit; a deleted or unreachable component does not hold up the others |

S4's tests need `TEST_DATABASE_URL` (the root `npm test` passes `DATABASE_URL_S4` from `.env` and starts
the local cluster); without it they are skipped, not failed.

## 2. End-to-end system test (`npm run test:e2e`)

[`scripts/e2e-test.js`](../scripts/e2e-test.js) starts a separate copy of all eight components on
other ports, with a 1 s heartbeat and 4 s expiry (production: 10 s and 30 s), then exercises the
system through the same shared-lib registry client the web app uses. It stops (SIGTERM), crashes
(SIGKILL), freezes (SIGSTOP) and restarts components to check the failure behaviour, and uses seeded
prices so it spends no Alpha Vantage requests. Results with observed timings:
[E2E-TEST-RESULTS.md](E2E-TEST-RESULTS.md).

| Area | Checks |
|---|---|
| Discovery and registry | All five services register with both registries; search returns name, description and URL; writes without the service key are refused |
| S1 to S5 functions | Register, login, wrong password; search, details, stale seeded price, invalid ticker; token required to trade; buy, idempotent retry, overspend, oversell, partial sale; value; analytics identities; user isolation; concurrent orders |
| Response times | Login, search, trade and analytics against the PR2 targets (measured locally) |
| Fault isolation and dynamic provisioning | Planned shutdown and crash of S5; rolling update without leaving discovery; S2, S4 and S1 each down while the rest keeps working |
| Registry failover | Hung primary (timeout path), crashed primary, restarted empty primary (case B), both registries down |
| Consumer | Web app and its runtime registry settings are served |

## 3. Browser walkthrough (manual, or scripted with headless Chrome)

The web app was exercised in Chrome against `npm run dev`: discovering and opening services,
creating an account, setting a balance, viewing a live Alpha Vantage price, buying, an overspend
rejection, portfolio, analytics and status pages, and then the failure cases: S5 stopped (it
disappears from Discover by itself and Analytics shows "temporarily unavailable"), the primary
registry killed (Discover switches to "Answered by the backup registry"), and S2 stopped (holdings
still listed, values and trading report unavailable stock data). These screens are the "operational
evidence" the final report asks for; take fresh screenshots from the cloud deployment for the report.

The scale-to-zero behaviour was checked the same way, with all eight components started from the
Code Engine image layout and one component that takes 4 s to answer (like an app starting from
zero): the start-up message appears and Discover waits for the wake; after the idle limit the
event streams close (registry subscribers drop to 0) and keep-alive calls stop; moving the mouse
wakes everything and reconnects; a deep link to a stock page waits for the wake and shows no error.

## Who tests what

PR2's module view assigns each module a tester who did not build it. The automated tests above are
the starting point: each assigned tester should read, run and extend the tests for their modules
and record the results in the project task spreadsheet.

| Module | Tester (PR2) | Tests |
|---|---|---|
| consumer-ui | Terence | Browser walkthrough, e2e consumer checks |
| registry | Rohaan | `registry/test`, e2e registry and failover checks |
| shared-lib | Rohaan | `shared-lib/test` |
| s1-account | Terence | `s1-account/test` |
| s2-stock | Rohaan | `s2-stock/test` |
| s3-trading | Kishore | `s3-trading/test` |
| s4-portfolio | Terence (task spreadsheet; PR2 Figure 3 says Kishore) | `s4-portfolio/test` |
| s5-analytics | Rohaan | `s5-analytics/test` |
