# MockTrade REST interfaces

Every component speaks HTTP/REST with JSON. Errors always have the same shape:

```json
{ "error": { "code": "INSUFFICIENT_FUNDS", "message": "Not enough virtual cash: …", "details": { "cash": 120, "cost": 230 } } }
```

Authentication:

- **User token**: `Authorization: Bearer <token>`. Issued by S1 at login, signed with S1's private
  key (RS256), valid for 1 hour, checked by each service with the public key. The user ID always
  comes from the verified token, never from the request.
- **Service key**: `X-Service-Key: <key>`. Shared by MockTrade services; needed for registry writes
  and the internal S4 trade route. Browsers never see it.

Every component also answers `GET /health` with `{ "status": "ok", "service": "…", … }`.

## Service Registry (primary and backup)

| Method and path | Auth | Purpose |
|---|---|---|
| `POST /services` | service key | Register `{ name, description, url, page, instanceId }`. 201 if new, 200 if already listed |
| `PUT /services/{name}/heartbeat` | service key | Refresh an instance; with the full entry in the body it re-creates the entry after a registry restart (REG-FR3). 404 if unknown and no entry given |
| `DELETE /services/{name}?instance={id}` | service key | Deregister one instance (the service disappears when its last instance leaves). Without `instance`, removes the service. Always 204 |
| `GET /services?q={term}` | public | Search name and description. Returns `{ role, uptimeMs, warmingUp, services: [{ name, description, url, page, registeredAt, lastHeartbeat, secondsSinceHeartbeat, instances }] }` |
| `GET /services/{name}` | public | Look up one service, or 404 |
| `GET /events` | public | Server-Sent Events: `hello`, `service-registered`, `service-deregistered`, `service-expired` |
| `GET /` | public | HTML page listing this registry's live services |

An instance whose last heartbeat is older than 30 s is never returned (checked when answering).
`warmingUp` is true for the first 15 s after the registry starts, while its list may be incomplete.

## S1 User Account Service (`account-service`)

| Method and path | Auth | Body | Returns |
|---|---|---|---|
| `POST /auth/register` | – | `{ username, password, displayName? }` | 201 `{ token, expiresAt, user }`; 409 `USERNAME_TAKEN`; 400 `INVALID_USERNAME`, `WEAK_PASSWORD` |
| `POST /auth/login` | – | `{ username, password }` | 200 `{ token, expiresAt, user }`; 401 `INVALID_CREDENTIALS`; 429 `TOO_MANY_ATTEMPTS` after 5 failures in 5 minutes |
| `POST /auth/logout` | token | – | 200. Tokens are stateless; the browser discards its copy |
| `GET /auth/me` | token | – | `{ user: { id, username, displayName, createdAt } }` |

Usernames: 3–30 letters, digits, `.`, `_`, `-` (case-insensitive). Passwords: 8–128 characters,
stored as `scrypt` hashes with a random salt.

## S2 Stock Information Service (`stock-service`)

| Method and path | Auth | Returns |
|---|---|---|
| `GET /stocks/search?ticker={q}` | – | `{ query, source, results: [{ symbol, name, exchange, region, currency, source }], note? }`. Seeded tickers match without using an Alpha Vantage request |
| `GET /stocks/{ticker}` | – | Company information plus `quote`. 404 `UNKNOWN_TICKER`; 400 `INVALID_TICKER` |
| `GET /stocks/{ticker}/quote?maxWaitMs=` | – | `{ symbol, price, open, high, low, volume, previousClose, change, changePercent, latestTradingDay, source, stale, asOf }`. Waits at most 0.8 s for Alpha Vantage before falling back (S3's budget); interactive callers may pass `maxWaitMs` up to 3000 |
| `GET /stocks/quotes?tickers=A,B` | – | `{ quotes: { A: quote, … }, errors: { B: { code, message } } }` (at most 25 tickers) |

`source` is `alpha-vantage` (fresh), `last-known` (expired cache) or `seed`; `stale: true` means
"possibly out of date". 503 `STOCK_DATA_UNAVAILABLE` only when no price exists at all.

## S3 Trading Service (`trading-service`)

| Method and path | Auth | Body | Returns |
|---|---|---|---|
| `POST /trades` | token | `{ side: "buy" \| "sell", ticker, quantity, requestId }` | 201 `{ trade, cash, holding, replayed: false, quote }`; 200 with `replayed: true` when the request ID was already executed |

Errors: 400 input errors; 404 `UNKNOWN_TICKER`; 409 `INSUFFICIENT_FUNDS`, `INSUFFICIENT_SHARES`,
`NO_PORTFOLIO`, `REQUEST_ID_REUSED` (nothing changed); 503 `STOCK_SERVICE_UNAVAILABLE`,
`PORTFOLIO_SERVICE_UNAVAILABLE` (nothing changed); 504 `TRADE_OUTCOME_UNKNOWN` (S4 did not answer in
time; retrying with the same `requestId` is safe). Time budget: S2 1 s, S4 1.5 s.

## S4 Portfolio Service (`portfolio-service`)

| Method and path | Auth | Body | Returns |
|---|---|---|---|
| `POST /portfolios` | token | `{ startingBalance, reset? }` | 201 portfolio. 409 `PORTFOLIO_EXISTS` unless `reset: true` (reset deletes holdings and trades) |
| `GET /portfolios/me` | token | – | `{ cash, startingBalance, realizedPL, tradeCount, holdings: [{ ticker, quantity, totalCost, averageCost }], … }`; 404 `NO_PORTFOLIO` |
| `GET /portfolios/me/value` | token | – | Holdings priced through S2: `{ cash, holdingsValue, totalValue, startingBalance, realizedPL, holdings: [… price, marketValue, priceStale], anyPriceStale }`; 503 `STOCK_DATA_UNAVAILABLE` |
| `GET /portfolios/me/trades?limit=20` | token | – | `{ trades: [{ requestId, side, ticker, quantity, price, total, realizedPL, priceStale, executedAt }] }` |
| `POST /internal/portfolios/{userId}/trades` | service key | `{ requestId, side, ticker, quantity, price, priceStale? }` | The atomic trade (S3 only) |

The atomic trade runs in one database transaction: lock the portfolio row, return the earlier result
if the request ID was seen, check cash or shares, update cash and holdings, record the trade. Cost
basis uses the average-cost method; a sale records its realized profit or loss.

## S5 Performance Analytics Service (`analytics-service`)

| Method and path | Auth | Returns |
|---|---|---|
| `GET /analytics/me` | token | `{ totalValue, startingBalance, totalPL, totalReturnPercent, realizedPL, unrealizedPL, cash, cashWeightPercent, holdings: [{ ticker, quantity, totalCost, marketValue, unrealizedPL, returnPercent, weightPercent }], bestPerformer, worstPerformer, anyPriceStale }` |

S5 forwards the user's token to `GET /portfolios/me/value`, so it can only see the caller's own
portfolio. 503 `PORTFOLIO_SERVICE_UNAVAILABLE` or `STOCK_DATA_UNAVAILABLE` when a dependency is down.

## Service Consumer (`consumer-ui`)

| Path | Purpose |
|---|---|
| `GET /` | The React web app (hash routes: `#/`, `#/login`, `#/stocks`, `#/stocks/{ticker}`, `#/trade`, `#/portfolio`, `#/analytics`, `#/status`, `#/service/{name}`) |
| `GET /config.js` | `window.MOCKTRADE_CONFIG = { registries: [primaryUrl, backupUrl], lookupTimeoutMs }`, from environment variables |
