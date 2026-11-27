# Demo script

About 12 minutes. Works on the cloud deployment (commands in the right-hand column use
`deploy/codeengine/manage.sh`) or locally (type the commands into the `npm run dev` window).

## Before the demo

- Run `npm run test:e2e` once and keep [E2E-TEST-RESULTS.md](E2E-TEST-RESULTS.md) open as backup evidence.
- Refresh seeded prices for the tickers you will show, so even the fallback is current:
  `cd s2-stock && npm run refresh-seed -- AAPL MSFT IBM` (3 of the 25 daily Alpha Vantage requests).
- Open the stock pages you will use once, so their prices are cached (1 hour), and do not use the live
  API heavily on demo day.
- Create one demo account with a portfolio and two or three trades, so Analytics has data.
- Keep a screen recording of a full run in case of a network problem.
- Have three windows ready: the web app, the primary registry page, the terminal.
- On the cloud: if MockTrade was switched off (`manage.sh shutdown`), run `manage.sh startup` first
  (about a minute). Every app sleeps when nobody uses MockTrade. A minute before you start, open the web
  app (or run `manage.sh wake`) and keep it open; it keeps every app awake while you use it. Warm the
  stock prices after that, since S2's cache starts empty when S2 wakes. For no pauses at all, run
  `manage.sh always-on` before the demo and `manage.sh scale-to-zero` straight after (always-on uses
  the free tier quickly: see DEPLOYMENT.md, "Costs").

## Script

| # | Show | Say (requirement) | Local command | Cloud command |
|---|---|---|---|---|
| 1 | System status page; primary registry page | Five services and two registries, each its own deployment (ASR1, ASR7). Every service registered with both registries (ASR2, REG-QR3). | – | `manage.sh status` |
| 2 | Discover: search "trad", click the result | The consumer searches the registry and redirects to the service page (CON-FR1–FR3, REG-FR4). The registry only gives out addresses; calls go direct. | – | – |
| 3 | Create an account, set a $10,000 balance | S1 stores a salted hash and issues a signed token (S1-FR1, S1-QR1, S1-FR6); S4 holds the cash (S4-FR6). | – | – |
| 4 | Stocks: AAPL details | S2 gets a live price from Alpha Vantage through its adapter and cache (S2-FR1–FR3, ASR8). | – | – |
| 5 | Trade: buy 5 AAPL; then try to buy 100,000 | Price from S2, then one atomic step in S4 (ASR6). The oversized order is refused and nothing changes (S3-QR1, QR2). | – | – |
| 6 | Portfolio and Analytics | Value from S4, profit/loss and return from S5 (S4-FR4, S5-FR1, FR2). | – | – |
| 7 | Stop S5 while Discover is open | It deregisters and disappears at once, without searching again (pub/sub events). Analytics says "temporarily unavailable"; trading and holdings still work (ASR3, S5-QR1). | `stop s5` | `manage.sh stop s5-analytics` |
| 8 | Start S5 | It registers again and reappears with no other change (ASR2). | `start s5` | `manage.sh start s5-analytics` |
| 9 | Crash S5 instead (local only) | No deregistration this time: it stays listed until 30 s pass without a heartbeat (REG-QR1). | `kill s5`, wait, `start s5` | – |
| 10 | Stop the primary registry; search and trade | Lookups fall back to the backup automatically; Discover says "Answered by the backup registry" (ASR4, CON-QR1). | `kill primary` | `manage.sh stop registry-primary` |
| 11 | Start the primary; System status | It starts empty and refills from heartbeats within one interval; meanwhile "not found" falls back to the backup (Case B). | `start primary` | `manage.sh start registry-primary` |
| 12 | Stop S2; Portfolio and Trade pages | Holdings still listed; values and trading say stock data is unavailable, nothing changed (S3-QR4). | `stop s2`, then `start s2` | `manage.sh stop s2-stock`, then `start` |

## Who presents what (proposal; the project asks for an equitable split)

| Member | Parts | Steps |
|---|---|---|
| Kishore Piratheepan | Registry basics, S1, S4 core, S5 | 1, 3, 6, 7–9 |
| Terence Jiang | S2, backup registry and failover, cloud deployment | 4, 10, 11, 12 |
| Rohaan Mirza | Consumer web app, S3, testing | 2, 5, test results |
