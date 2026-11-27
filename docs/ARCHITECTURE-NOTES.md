# Architecture notes: from the PR2 design to the code

This maps the views in Progress Report 2 to the implementation and lists every place the
implementation refines or departs from PR2, with the reason. Use it when updating the architecture
documentation for the final report.

## Where each PR2 element lives

| PR2 element | Implementation |
|---|---|
| Service Registry, primary and backup (same code, chosen by configuration) | [`registry/src/app.js`](../registry/src/app.js), store in [`registry/src/store.js`](../registry/src/store.js); `REGISTRY_ROLE=primary\|backup` |
| Read-time expiry filter (REG-QR1) | `isLive()` in `store.js`: an instance older than `EXPIRY_MS` (30 s) is ignored on every read |
| `registry-client`: `registerAndBeat`, `shutdown`, `lookup` with failover | [`shared-lib/registry-client.js`](../shared-lib/registry-client.js) |
| URL cache (30 s) and primary-down memory (30 s) | `urlCache` and `primaryDownUntil` in `registry-client.js` |
| `auth-middleware` `requireUser()` | [`shared-lib/middleware.js`](../shared-lib/middleware.js), RS256 verification in [`shared-lib/jwt.js`](../shared-lib/jwt.js) |
| Service key on registry writes and internal routes (REG-QR2) | `requireServiceKey()` in `middleware.js` (constant-time comparison) |
| S1 token issuer, password hashing, user repository | [`s1-account/src/`](../s1-account/src/): `app.js`, `passwords.js`, `users.js` |
| S2 quote provider adapter, price cache, seeded data | [`s2-stock/src/providers/alphaVantage.js`](../s2-stock/src/providers/alphaVantage.js), [`stockService.js`](../s2-stock/src/stockService.js), [`seed/stocks.json`](../s2-stock/seed/stocks.json), quota in [`quota.js`](../s2-stock/src/quota.js) |
| S3 trade coordinator, clients for S2 and S4 (timeouts 1 s and 1.5 s) | [`s3-trading/src/app.js`](../s3-trading/src/app.js), [`clients.js`](../s3-trading/src/clients.js) |
| S4 atomic trade operation (ASR6) | `applyTrade()` in [`s4-portfolio/src/portfolios.js`](../s4-portfolio/src/portfolios.js): one transaction, row lock, request-ID check, conditional update |
| S5 return calculator, client for S4 | [`s5-analytics/src/analytics.js`](../s5-analytics/src/analytics.js), [`portfolioClient.js`](../s5-analytics/src/portfolioClient.js) |
| Consumer pages: search, stocks, trade, portfolio, analytics, login | [`consumer-ui/src/pages/`](../consumer-ui/src/pages/) |
| Connectors C1–C5 | C1/C2/C3: HTTP/REST + JSON via `shared-lib/http.js`, every call with a timeout; C4: `pg` with one login per service; C5: HTTPS to Alpha Vantage inside the adapter only |
| Allocation view (one Code Engine app per component, registries max 1) | [`deploy/codeengine/`](../deploy/codeengine/): one image built by Code Engine ([`Dockerfile`](../deploy/codeengine/Dockerfile)), run as eight apps; each component also keeps its own `Dockerfile` for Docker Compose |

## Refinements and changes since PR2

| # | Change | Why |
|---|---|---|
| 1 | **Instance IDs in registry entries.** Each process registers with its own instance ID; deregistering removes only that instance, and a service stays listed while any instance is alive. | On Code Engine an update starts the new revision before stopping the old one. Without this, the old instance's deregistration would remove the service until the new one's next heartbeat (up to 10 s), and scaling out (PR2 Section 6.4) would have the same gap. |
| 2 | **Publish-subscribe for registry changes.** The registry publishes `service-registered`, `service-deregistered` and `service-expired` over Server-Sent Events (`GET /events`); the consumer subscribes to both registries and refreshes its list at once. | This is exactly the "where pub/sub would fit" design in PR2 Section 10.3, and the final report outline asks for a pub/sub design. It stays inside the registry and the consumer; the trade path keeps synchronous REST. |
| 3 | **Registry `warmingUp` flag.** For 15 s after start a registry says its list may be incomplete; the consumer's search then merges it with the other registry's list. | Case B (PR2 Figure 7) covered single lookups; this covers the service search too, so a restarted primary never shows a partial list. |
| 4 | **Interface additions.** S2: `GET /stocks/{ticker}/quote` and `GET /stocks/quotes?tickers=` (batch). S4: `GET /portfolios/me/trades`. Registry: `GET /events`, `GET /` status page. | S3 and S4 need prices without company profiles; S4 values a whole portfolio with one call to S2; the consumer shows trade history; demo visibility. Full list in [API.md](API.md). |
| 5 | **S2 soft deadline with background refill.** With a fallback price in hand S2 answers within 0.8 s on the trade path (2.5 s when a person views a stock, still inside the 3 s target), but lets the Alpha Vantage call finish and caches its answer. | The late answer would otherwise be a wasted request from a 25-per-day quota; Alpha Vantage often takes about a second, so the stock page waits a little longer for a live price. |
| 6 | **S2 remembers unknown tickers** (for the cache lifetime) and checks every quote's symbol. | A typo costs at most one request; S2-QR3 data integrity. |
| 7 | **Trade outcomes are reported precisely.** S3 answers 503 "nothing changed" when S4 was never reached and 504 `TRADE_OUTCOME_UNKNOWN` when S4 did not answer in time; the consumer then offers "Retry safely" with the same request ID. A request ID reused for a different order is refused (409). | Makes S3-QR4 and S3-QR5 visible to the user and answers reliability question (iii). |
| 8 | **S5 forwards the user's token to S4** instead of using a service key. | S4 keeps deciding whose data is returned from the verified token alone (S4-QR2); S5 holds no secret. |
| 9 | **Average-cost accounting.** S4 records each sale's realized profit or loss; S5 reports realized + unrealized = total. | Gives S5 the numbers for S5-FR1 without reading prices itself (S5-QR2). |
| 10 | **Login throttling** (5 failures per username in 5 minutes) and **scrypt** password hashes with a random salt. | PR2 asked for salted hashes (S1-QR1); throttling limits password guessing. |
| 11 | **System status page** in the consumer and a dashboard page on each registry. | Shows both registries' lists, the browser's failover state and every service's health during the demo. |
| 12 | **Scale-to-zero on Code Engine instead of one instance always running.** Every app may stop when idle (min-scale 0, max 1). The web app wakes the components when someone opens it (`GET /api/wake` on its own server pings every component's `/health`, then waits until the services have registered), keeps them awake every 45 s while the person is active, and stops all background traffic (polling, event streams) after 10 minutes without input. `CE_MODE=always-on` restores PR2's min-scale 1. | PR2 Section 6 kept one instance of every app running so heartbeats never stop. Eight always-on apps use Code Engine's monthly free tier in about 28 hours; with scale-to-zero an idle deployment costs nothing, which our budget requires. Discovery is unchanged: an app that scales to zero deregisters on SIGTERM like any planned shutdown and registers again when it starts. Trade-offs: the first visit after a quiet period waits 10–20 s, and S2's in-memory cache and quota counter restart more often. |
| 13 | **One image for all components on Code Engine** ([`deploy/codeengine/Dockerfile`](../deploy/codeengine/Dockerfile)); `COMPONENT` chooses what each app starts. | One build instead of eight (minutes, not half an hour) and one copy in the container registry's 512 MB free quota. Each component is still its own app with its own configuration, secrets, scaling and lifecycle; `deploy.sh s2-stock` updates S2 alone. |
| 14 | **Registration retried after 2 s** (instead of the next 10 s heartbeat) when a write to a registry fails. | A registry that is starting (or waking from zero) learns about the services within seconds, so the wake finishes quickly and a restarted primary refills sooner. |

PR2 inconsistency to fix in the final report: Figure 3 lists s4-portfolio as built by Terence and
tested by Kishore, while the combined view (Section 13) and the task spreadsheet assign the build to
Kishore and the testing to Terence.

## Timing values

The code uses PR2's design targets as defaults: heartbeat 10 s, expiry 30 s, registry lookup timeout
2 s, URL cache 30 s, primary skipped for 30 s after a failure, S2 price cache 1 hour, S2 waits 0.8 s
for Alpha Vantage on the trade path (2.5 s for the stock page), S3 allows S2 1 s and S4 1.5 s, token
lifetime 1 hour. All are environment variables
(see [`.env.example`](../.env.example)). The end-to-end test shortens the registry timings (1 s
heartbeat, 4 s expiry) so it runs quickly; measured results are in [E2E-TEST-RESULTS.md](E2E-TEST-RESULTS.md).

## Known limits (unchanged from PR2)

- Both registries down: no new lookups (calls to already-known URLs keep working).
- One region and one database instance: a failure of either stops more than one component.
- One shared service key: any compromised service could call internal routes.
- Logout discards the token in the browser; a copied token works until it expires (1 hour).
- S2's quota counter is per instance and restarts with S2; Alpha Vantage's own refusal is the backstop.
- On the scale-to-zero deployment the first request after a quiet period waits for the apps to start
  (10–20 s); the web app shows a message meanwhile.
