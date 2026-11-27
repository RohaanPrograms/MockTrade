# MockTrade

A cloud-based stock market trading simulator built from independently deployable microservices.
Users create an account, choose a starting balance of virtual cash, search stocks, buy and sell
shares, and track how their simulated portfolio performs. No real money is used and no real orders
are placed.

CS4471A/CS9549A Software Architectures, Group 17: Kishore Piratheepan, Terence Jiang, Rohaan Mirza.

The project's real subject is the infrastructure: services register themselves with a **service
registry** while they run, a **service consumer** (the web app) discovers them through it, and the
registry is replicated (primary + backup) so it is not a single point of failure.

## Architecture

```mermaid
flowchart LR
  user([Trader's browser]) --> ui[Service Consumer<br/>web app]
  ui -- "1. where is X?" --> primary[(Primary registry)]
  ui -. "on timeout, error or 'not found'" .-> backup[(Backup registry)]
  ui -- "2. call X directly" --> svc
  subgraph svc [Services, each its own deployment]
    s1[S1 Account] ~~~ s2[S2 Stock Info] ~~~ s3[S3 Trading] ~~~ s4[S4 Portfolio] ~~~ s5[S5 Analytics]
  end
  svc -- "register, heartbeat every 10 s, deregister (to both)" --> primary & backup
  s1 --> db1[(Accounts DB)]
  s4 --> db4[(Portfolio DB)]
  s2 --> av[Alpha Vantage API]
```

| Component | Folder | What it does | Requirements |
|---|---|---|---|
| Service Registry (primary and backup) | [`registry/`](registry/) | Register, heartbeat, deregister, search and look up services; publishes change events | REG-FR1–FR5, REG-QR1–QR3, ASR2, ASR4 |
| Service Consumer | [`consumer-ui/`](consumer-ui/) | React web app: service search box, clickable results, a page per service, system status | CON-FR1–FR3, CON-QR1 |
| S1 User Account | [`s1-account/`](s1-account/) | Register, log in, log out; salted password hashes; signed, expiring tokens | S1-FR1–FR6, S1-QR1–QR3, ASR5 |
| S2 Stock Information | [`s2-stock/`](s2-stock/) | Ticker search, company information, prices from Alpha Vantage, with cache and seeded fallback | S2-FR1–FR5, S2-QR1–QR5, ASR8 |
| S3 Trading | [`s3-trading/`](s3-trading/) | Coordinates buy/sell: price from S2, then one atomic update in S4 | S3-FR1–FR6, S3-QR1–QR6 |
| S4 Portfolio | [`s4-portfolio/`](s4-portfolio/) | Starting balance, cash, holdings, atomic trades, valuation, trade history | S4-FR1–FR7, S4-QR1–QR4, ASR6 |
| S5 Performance Analytics | [`s5-analytics/`](s5-analytics/) | Profit/loss, percentage return, allocation | S5-FR1–FR4, S5-QR1–QR4 |
| Shared library | [`shared-lib/`](shared-lib/) | Registry client with failover, token signing and checking, middleware | ASR2, ASR4, ASR5 |

How it behaves when something fails (all covered by the automated tests):

| What fails | What still works | What the user sees |
|---|---|---|
| Primary registry | Everything | The first lookup waits up to 2 s, then the backup answers |
| Both registries | Calls to already-known URLs | Service search and new lookups fail |
| S1 Account | Everything for logged-in users (tokens are checked locally) | New logins fail |
| S2 Stock Info | Login, holdings | Prices, trading, value and analytics say "stock data unavailable" |
| Alpha Vantage only | Search and trading at the last known or seeded price | Price marked "possibly out of date" |
| S3 Trading | Login, search, portfolio, analytics | Trading unavailable |
| S4 Portfolio | Login, stock search | Trades refused with nothing changed |
| S5 Analytics | Everything else | Analytics page "temporarily unavailable" |

More detail: [docs/ARCHITECTURE-NOTES.md](docs/ARCHITECTURE-NOTES.md) (how the code realises the PR2
views, and what changed), [docs/API.md](docs/API.md) (every REST interface).

## Run it locally

Needs **Node.js 22 or newer** and **PostgreSQL** (any install; Docker is optional).

```bash
npm run setup     # creates .env (new keys), installs every package, builds the web app
npm run dev       # starts both registries, S1–S5 and the web app
```

Open <http://localhost:8080>. The registries also have their own pages: <http://localhost:4000>
(primary) and <http://localhost:4001> (backup).

- **Database.** On macOS/Linux, `npm run dev` starts a private PostgreSQL cluster on port 5433 in
  `.data/` (via [`scripts/local-postgres.sh`](scripts/local-postgres.sh)), using the PostgreSQL
  binaries already on your machine. Elsewhere, point `DATABASE_URL_S1`/`DATABASE_URL_S4` in `.env`
  at any PostgreSQL and run [`deploy/postgres/init.sql`](deploy/postgres/init.sql) once.
- **Stock prices.** Put your free Alpha Vantage key in `.env` (`ALPHA_VANTAGE_API_KEY=`). Without
  one, S2 serves seeded prices, marked as possibly out of date. The free plan allows 25 requests a
  day; S2 caches prices for an hour and never sends more than 5 a minute.
- **With Docker instead:** `docker compose up --build` (after `npm run setup -- --no-install`).

While `npm run dev` runs, type commands to demonstrate dynamic provisioning:

```text
stop s5        planned shutdown: S5 deregisters and vanishes from the web app at once
kill s5        crash: no deregistration; the registries drop it after 30 s without heartbeats
start s5       it registers again and reappears, with no other change
kill primary   registry failover: lookups move to the backup
start primary  the restarted primary refills its list from the next heartbeats
status         what is running
```

## Tests

```bash
npm test          # unit tests of every package (S4's run against PostgreSQL)
npm run test:e2e  # the whole system: requirements, failures, failover (about 40 s)
```

The end-to-end test starts its own copy of the system on separate ports with a 1 s heartbeat, and
stops, crashes, freezes and restarts components to check each requirement. Latest results:
[docs/E2E-TEST-RESULTS.md](docs/E2E-TEST-RESULTS.md). Test strategy: [docs/TESTING.md](docs/TESTING.md).

## Deploy to IBM Cloud

Each component runs as its own IBM Cloud Code Engine app; Code Engine builds the image from this
repository. Every app scales to zero when nobody is using MockTrade (so an idle deployment costs
nothing), and the web app starts them again when someone opens it.

```bash
cp deploy/codeengine/cloud.env.example deploy/codeengine/cloud.env   # add the database URLs
deploy/codeengine/deploy.sh
```

Step-by-step guide, database options and costs: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
Switch it off completely with `deploy/codeengine/manage.sh shutdown` and back on with
`deploy/codeengine/manage.sh startup` (same addresses, all data kept). Results of testing the live
deployment, with screenshots: [docs/CLOUD-TEST-RESULTS.md](docs/CLOUD-TEST-RESULTS.md).
Demo script for the presentation: [docs/DEMO.md](docs/DEMO.md).

## Repository layout

```text
registry/        Service Registry (same code runs as primary and backup)
consumer-ui/     Service Consumer: React web app + small server for runtime config
s1-account/ … s5-analytics/   the five microservices (each has src/, test/, Dockerfile)
shared-lib/      registry client, token helpers, middleware (no third-party dependencies)
scripts/         setup, local runner, local PostgreSQL, test runners
deploy/          PostgreSQL init script, IBM Cloud Code Engine scripts
docs/            architecture notes, API, deployment, demo, testing, test results
```

## Technologies

Node.js 22+ and Express 5 for every service; React 19 and Vite for the web app; PostgreSQL (via
`pg`) for S1 and S4; Alpha Vantage for market data; Docker images run on IBM Cloud Code Engine.
Communication is synchronous HTTP/REST with JSON, plus Server-Sent Events for registry change
notifications. Third-party software: Node.js, Express, React, Vite, node-postgres (`pg`),
PostgreSQL, Docker, IBM Cloud Code Engine, Alpha Vantage API.
