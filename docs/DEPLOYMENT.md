# Deploying MockTrade to IBM Cloud

MockTrade runs on **IBM Cloud Code Engine**, one app per component, as planned in PR2 (Section 6).
Code Engine builds one image from this repository (no Docker needed on your computer) and runs it as
eight separate apps; each app's `COMPONENT` variable chooses what it starts.

| Code Engine app | `COMPONENT` | Instances | Secrets it reads |
|---|---|---|---|
| `registry-primary` | `registry` (`REGISTRY_ROLE=primary`) | 0–1 | `mocktrade-shared` |
| `registry-backup` | `registry` (`REGISTRY_ROLE=backup`) | 0–1 | `mocktrade-shared` |
| `consumer-ui` | `consumer-ui` | 0–1 | – |
| `s1-account` | `s1-account` | 0–1 | `mocktrade-shared`, `mocktrade-s1` |
| `s2-stock` | `s2-stock` | 0–1 | `mocktrade-shared`, `mocktrade-s2` |
| `s3-trading` | `s3-trading` | 0–1 | `mocktrade-shared` |
| `s4-portfolio` | `s4-portfolio` | 0–1 | `mocktrade-shared`, `mocktrade-s4` |
| `s5-analytics` | `s5-analytics` | 0–1 | `mocktrade-shared` |

Plus PostgreSQL with two databases and two logins (S1 and S4 only).

## How it stays inside the free tier (scale-to-zero)

Every app **scales to zero** about a minute after nobody is using MockTrade, so an idle deployment
costs nothing. When someone opens the web app, it asks its own server to wake every component
(`GET /api/wake`, [consumer-ui/waker.js](../consumer-ui/waker.js)): each app starts on that request,
the services register with both registries as they start, and the page shows "Starting MockTrade's
services…" for the 10–20 seconds this takes. While the person is active and the tab is visible the
page repeats the call every 45 s, so nothing stops mid-session; after 10 minutes without input (or
with the tab hidden) it stops all background traffic, and every app can scale to zero again.

This changes nothing in how services are found. The web app still discovers every service through
the registry; the wake list only starts sleeping apps. A service scaling to zero deregisters on
SIGTERM like any planned shutdown, and a service that was stopped (`manage.sh stop`) stays absent
even though it is on the wake list.

For a demo where even a 15-second start is unwelcome, either open the web app (or run
`manage.sh wake`) a minute before, or switch to `manage.sh always-on` for the duration and back to
`manage.sh scale-to-zero` right after (see the costs below).

## 1. Install the CLI and log in (once)

1. Install the IBM Cloud CLI: <https://cloud.ibm.com/docs/cli?topic=cli-install-ibmcloud-cli>.
   Without administrator rights, unpack the binary archive instead (macOS on Apple silicon shown):
   ```bash
   mkdir -p ~/.local/share/ibmcloud-cli ~/.local/bin && cd ~/.local/share/ibmcloud-cli
   curl -fsSL https://download.clis.cloud.ibm.com/ibm-cloud-cli-dn/2.49.0/binaries/IBM_Cloud_CLI_2.49.0_macos_arm64.tgz | tar -xz
   ln -sf ~/.local/share/ibmcloud-cli/IBM_Cloud_CLI/ibmcloud ~/.local/bin/ibmcloud   # add ~/.local/bin to PATH
   ```
2. Add the plugins: `ibmcloud plugin install code-engine -f` and `ibmcloud plugin install container-registry -f`
3. Log in with the account that has the course credits: `ibmcloud login --sso -r us-east`
   (it shows a link; open it while logged in to cloud.ibm.com and paste the one-time code).
4. Choose the resource group: `ibmcloud target -g Default`

We use `us-east` (Washington DC) because it is next to Neon's `AWS US East 1` region, which keeps
database round trips short. Any Code Engine region works.

## 2. Create the database

S1 and S4 each need their own database and login. Pick one option.

### Option A: a hosted PostgreSQL with a free tier (Neon) — what we use

The project description allows any database infrastructure, so a free hosted PostgreSQL works. It
runs outside IBM Cloud, which the final report should say.

1. Create a free account and project at <https://neon.tech> (no credit card). Pick the region
   **AWS US East 1 (N. Virginia)** to sit next to Code Engine's `us-east`.
2. Copy the project's connection string (*Connect* in the dashboard). It looks like
   `postgresql://neondb_owner:<password>@ep-xxxx.us-east-1.aws.neon.tech/neondb?sslmode=require`.
   Use the direct connection (host without `-pooler`).
3. Create the two logins and databases with passwords of your own (letters and digits only):

   ```bash
   psql "<connection string>" -v s1_password='<S1 password>' -v s4_password='<S4 password>' \
     -f deploy/postgres/hosted-init.sql
   ```

   No `psql`? Paste the file into Neon's SQL Editor and replace `:'s1_password'` and
   `:'s4_password'` with your passwords in single quotes.
4. Settings for step 3: the same host, each login with its own database, no CA certificate:

   ```text
   DATABASE_URL_S1=postgres://s1_user:<S1 password>@ep-xxxx.us-east-1.aws.neon.tech/mocktrade_accounts?sslmode=verify-full
   DATABASE_URL_S4=postgres://s4_user:<S4 password>@ep-xxxx.us-east-1.aws.neon.tech/mocktrade_portfolio?sslmode=verify-full
   DATABASE_SSL=require
   ```

   `verify-full` checks Neon's certificate (node-postgres treats `require` the same way but prints a
   warning). Leave out Neon's `channel_binding=require`; the services do not need it.

Neon's free tier also scales to zero after 5 minutes without queries; the first query after that
takes a second or so longer.

### Option B: IBM Cloud Databases for PostgreSQL (inside IBM Cloud, as in PR2 Figure 5)

A paid service (no free tier), so it does not fit a near-zero budget. Provisioning takes 15–30 minutes.

```bash
ibmcloud resource service-instance-create mocktrade-db databases-for-postgresql standard us-east
ibmcloud resource service-instance mocktrade-db            # repeat until "State: active"
ibmcloud resource service-key-create mocktrade-db-admin Administrator --instance-name mocktrade-db
ibmcloud resource service-key mocktrade-db-admin --output json > db-admin.json   # do not commit this
```

In `db-admin.json`, find `connection.postgres.composed[0]` (the admin URL) and
`connection.postgres.certificate.certificate_base64` (the CA certificate), then:

```bash
echo '<certificate_base64>' | base64 --decode > ibm-db-ca.pem
PGSSLROOTCERT=ibm-db-ca.pem psql "<admin connection URL>" \
  -v s1_password='<S1 password>' -v s4_password='<S4 password>' -f deploy/postgres/hosted-init.sql
```

Settings for step 3: `DATABASE_URL_S1` and `DATABASE_URL_S4` as above with `sslmode=verify-full`, and
`DATABASE_CA_CERT=<certificate_base64>`.

## 3. Deploy

```bash
npm run setup -- --no-install        # only if you have no .env yet: creates the service key and token keys
cp deploy/codeengine/cloud.env.example deploy/codeengine/cloud.env
# edit cloud.env: the two database URLs (and the CA certificate for option B)
deploy/codeengine/deploy.sh
```

The script creates the `mocktrade` project, stores the keys as Code Engine secrets (never in code or
GitHub), has Code Engine build the image from the uploaded source (3–6 minutes; `.ceignore` keeps
`.env`, `cloud.env`, local data and `node_modules` out of the upload), then creates the apps:
registries first, then the web app and the five services. It ends with:

```text
Web app:           https://consumer-ui.<subdomain>.us-east.codeengine.appdomain.cloud
Primary registry:  https://registry-primary.<subdomain>.us-east.codeengine.appdomain.cloud
Backup registry:   https://registry-backup.<subdomain>.us-east.codeengine.appdomain.cloud
```

After code changes run it again: `deploy/codeengine/deploy.sh` (everything) or
`deploy/codeengine/deploy.sh s2-stock` (builds, then updates only S2). An update is a rolling
update: the new instance registers before the old one deregisters, so the service never leaves
discovery. `--no-build` reapplies settings with the last image.

All teammates who deploy must use the same `.env` keys (share them privately, not through GitHub);
a different `SERVICE_KEY` or token key pair would break registration and logins.

## 4. Check it

- Open the web app: after the start-up message, **Discover** lists five services and **System
  status** shows both registries up.
- `deploy/codeengine/manage.sh status` lists the apps; `manage.sh logs s1-account` shows a log;
  `manage.sh wake` starts everything and lists what answered.

## 5. Demonstrate dynamic provisioning and failover on the cloud

Run `manage.sh wake` (or open the web app) first, and keep the web app open during the demo.

| Command | What happens |
|---|---|
| `deploy/codeengine/manage.sh stop s5-analytics` | The app is deleted; its instance receives SIGTERM, deregisters from both registries and disappears from Discover immediately. Login, stocks, trading and the portfolio keep working. |
| `deploy/codeengine/manage.sh start s5-analytics` | Re-created from the same image (no rebuild, about 30 s). It registers and reappears. |
| `deploy/codeengine/manage.sh stop registry-primary` | Lookups time out on the primary once (2 s), then go to the backup automatically; trading continues. |
| `deploy/codeengine/manage.sh start registry-primary` | The new primary starts empty; services' heartbeats refill it within seconds, and "not found" answers fall back to the backup meanwhile. |

Scale-to-zero itself is also a live example of dynamic provisioning: leave the web app alone for a
couple of minutes and the registries' pages (`<registry URL>/`) show the services deregistering as
Code Engine stops them; open the web app and they register again.

## 6. Switching MockTrade off and on

Day to day nothing is needed: every app stops by itself about a minute after the last person
leaves, and a stopped app costs nothing. For a complete off switch (holidays, after the demo, or so
that no visitor can start it):

```bash
deploy/codeengine/manage.sh shutdown   # about 15 s: deletes the eight apps; the web address answers "not found"
deploy/codeengine/manage.sh startup    # about 1 min: re-creates them from the same image, at the same addresses
```

`shutdown` keeps the image, the secrets, the project and the database, so after `startup` every
account, portfolio and trade is still there and no rebuild is needed. Both commands work from any
teammate's computer that is logged in to the IBM Cloud account (the image in use is recorded in the
project's `mocktrade-deploy` configmap). If a command says "not logged in", run
`ibmcloud login --sso -r us-east -g Default` first.

## 7. Costs

Code Engine's monthly free tier: **100,000 vCPU-seconds, 200,000 GB-seconds and 100,000 HTTP
requests**. Beyond it: $0.00003431 per vCPU-second, $0.00000356 per GB-second and $0.538 per million
requests (US pricing, November 2026; see <https://www.ibm.com/products/code-engine/pricing>).
Scaled-to-zero apps use nothing.

| | While someone uses MockTrade | Free tier covers |
|---|---|---|
| CPU (8 apps × 0.125 vCPU) | 3,600 vCPU-seconds per hour | about 27 hours per month |
| Memory (8 apps × 0.25 GB) | 7,200 GB-seconds per hour | about 27 hours per month |
| HTTP requests (heartbeats, wake calls, page refreshes) | about 5,000 per hour | about 20 hours per month; then ~$0.003 per hour |
| Image builds | a few hundred vCPU-seconds per build | a negligible share |

Idle time costs nothing, so a month of development, testing and a demo stays inside the free tier.
`always-on` is different: eight running apps use the whole free tier in about 28 hours and then
cost about US$3.60 per day, so use it only for a demo and switch back afterwards.

The image lives in IBM Cloud Container Registry (free: 512 MB of storage and 5 GB of public pull
traffic per month). Code Engine pulls it over the private network, which does not count as traffic,
and one image is about 70 MB; `manage.sh cleanup-images` deletes all but the two newest.

To watch spending: `deploy/codeengine/manage.sh usage` shows this month's charges, and in the console
*Manage → Billing and usage → Spending notifications* can email you at a threshold such as $1.

When the course ends: `deploy/codeengine/manage.sh delete-everything` (the project, its apps and
secrets, and the stored images), then delete the Neon project.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| The web address answers "Not Found" | MockTrade was switched off with `manage.sh shutdown`: run `manage.sh startup`. |
| "Starting MockTrade's services…" for more than a minute | `manage.sh wake` shows which component did not answer; `manage.sh logs <app>` shows why. |
| A service never appears in Discover | "Missing required environment variable" in its log means a secret is missing (rerun `deploy.sh`); "Registration … failed: HTTP 401" means the service key differs between apps. |
| "The database is not reachable right now" | Wrong `DATABASE_URL_*`, password or TLS setting in `cloud.env`; fix it and rerun `deploy.sh --no-build s1-account s4-portfolio`. The service keeps retrying meanwhile. |
| Browser console shows CORS errors | A service's `ALLOWED_ORIGINS` must be the web app's URL: rerun `deploy.sh --no-build <service>`. |
| Prices marked "possibly out of date" | The Alpha Vantage daily limit (25 requests) was reached; System status shows the count. Prices from the cache and the seed file keep MockTrade usable. S2 keeps its cache in memory, so it starts empty after scaling to zero. |
| Logins stop working after a redeploy | The token key pair changed: everyone must use the same `.env` keys. |
