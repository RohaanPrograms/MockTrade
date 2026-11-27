# Deploying MockTrade to IBM Cloud

MockTrade runs on **IBM Cloud Code Engine**, one app per component, as planned in PR2 (Section 6):

| Code Engine app | Image built from | Instances | Secrets it reads |
|---|---|---|---|
| `registry-primary` | `registry/Dockerfile` (`REGISTRY_ROLE=primary`) | exactly 1 | `mocktrade-shared` |
| `registry-backup` | `registry/Dockerfile` (`REGISTRY_ROLE=backup`) | exactly 1 | `mocktrade-shared` |
| `consumer-ui` | `consumer-ui/Dockerfile` | 1 | – |
| `s1-account` | `s1-account/Dockerfile` | 1 (min 1) | `mocktrade-shared`, `mocktrade-s1` |
| `s2-stock` | `s2-stock/Dockerfile` | 1 (min 1) | `mocktrade-shared`, `mocktrade-s2` |
| `s3-trading` | `s3-trading/Dockerfile` | 1 (min 1) | `mocktrade-shared` |
| `s4-portfolio` | `s4-portfolio/Dockerfile` | 1 (min 1) | `mocktrade-shared`, `mocktrade-s4` |
| `s5-analytics` | `s5-analytics/Dockerfile` | 1 (min 1) | `mocktrade-shared` |

Plus PostgreSQL with two databases and two logins (S1 and S4 only). Code Engine builds every image
itself from this repository, so you do not need Docker on your computer.

Every app keeps at least one instance running: an app scaled to zero would stop sending heartbeats
and drop out of the registry, and a registry scaled to zero would lose its in-memory list (ASR7).
Each service finds its own public URL from Code Engine's `CE_APP`, `CE_SUBDOMAIN` and `CE_DOMAIN`
variables (`https://$CE_APP.$CE_SUBDOMAIN.$CE_DOMAIN`) and registers it.

## 1. Install the CLI and log in (once)

1. Install the IBM Cloud CLI: <https://cloud.ibm.com/docs/cli?topic=cli-install-ibmcloud-cli>
   (macOS/Linux: `curl -fsSL https://clis.cloud.ibm.com/install/osx | sh`, or `.../install/linux`).
2. Add the Code Engine plugin: `ibmcloud plugin install code-engine -f`
3. Log in with the account that has the course credits: `ibmcloud login --sso`
4. Choose a region and resource group (console: *Manage → Account → Resource groups*):
   `ibmcloud target -r us-south -g Default`

## 2. Create the database

S1 and S4 each need their own database and login. Pick one option.

### Option A: IBM Cloud Databases for PostgreSQL (inside IBM Cloud, as in PR2 Figure 5)

This is a paid service; check that your credits cover it. Provisioning takes 15–30 minutes.

```bash
ibmcloud resource service-instance-create mocktrade-db databases-for-postgresql standard us-south
ibmcloud resource service-instance mocktrade-db            # repeat until "State: active"
ibmcloud resource service-key-create mocktrade-db-admin Administrator --instance-name mocktrade-db
ibmcloud resource service-key mocktrade-db-admin --output json > db-admin.json   # do not commit this
```

In `db-admin.json`, find `connection.postgres.composed[0]` (the admin connection URL) and
`connection.postgres.certificate.certificate_base64` (the CA certificate). Then create the two
logins and databases with passwords of your own (letters and digits only, so they need no escaping):

```bash
echo '<certificate_base64>' | base64 --decode > ibm-db-ca.pem
PGSSLROOTCERT=ibm-db-ca.pem psql "<admin connection URL>" \
  -v s1_password='<S1 password>' -v s4_password='<S4 password>' -f deploy/postgres/hosted-init.sql
```

If `CREATE ROLE` is refused, create the users with the Cloud Databases plugin instead
(`ibmcloud plugin install cloud-databases`, then `ibmcloud cdb user-create mocktrade-db s1_user <password>`
and the same for `s4_user`) and run only the `CREATE DATABASE`, `REVOKE` and `GRANT` lines.

Settings for step 3 (host and port come from the admin URL):

```text
DATABASE_URL_S1=postgres://s1_user:<S1 password>@<host>:<port>/mocktrade_accounts?sslmode=verify-full
DATABASE_URL_S4=postgres://s4_user:<S4 password>@<host>:<port>/mocktrade_portfolio?sslmode=verify-full
DATABASE_CA_CERT=<certificate_base64>
```

### Option B: a hosted PostgreSQL with a free tier (for example Neon)

The project description allows any database infrastructure, so a free hosted PostgreSQL works too.
It runs outside IBM Cloud, which the final report should say.

1. Create a free account and project at <https://neon.tech>; pick the region closest to your Code
   Engine region (for `us-south`, an AWS US East region).
2. Copy the project's connection string (*Connect* in the dashboard). It looks like
   `postgresql://neondb_owner:<password>@ep-xxxx.us-east-2.aws.neon.tech/neondb?sslmode=require`.
3. Create the two logins and databases with passwords of your own (letters and digits only):

   ```bash
   psql "<connection string>" -v s1_password='<S1 password>' -v s4_password='<S4 password>' \
     -f deploy/postgres/hosted-init.sql
   ```

   No `psql`? Paste the file into Neon's SQL Editor and replace `:'s1_password'` and
   `:'s4_password'` with your passwords in single quotes.
4. Settings for step 3: the same host, each login with its own database, and no CA certificate:

   ```text
   DATABASE_URL_S1=postgres://s1_user:<S1 password>@ep-xxxx.us-east-2.aws.neon.tech/mocktrade_accounts?sslmode=require
   DATABASE_URL_S4=postgres://s4_user:<S4 password>@ep-xxxx.us-east-2.aws.neon.tech/mocktrade_portfolio?sslmode=require
   DATABASE_SSL=require
   ```

Neon's free tier pauses the database after a few minutes without queries; the first request after
a pause can take a second or two while it wakes up.

## 3. Deploy

```bash
npm run setup -- --no-install        # only if you have no .env yet: creates the service key and token keys
cp deploy/codeengine/cloud.env.example deploy/codeengine/cloud.env
# edit cloud.env: database URLs (and the CA certificate for option A)
deploy/codeengine/deploy.sh
```

The script creates the `mocktrade` project, stores the keys as Code Engine secrets (never in code or
GitHub), then creates the apps in order: registries, web app, services. Each image is built by Code
Engine from the uploaded source; `.ceignore` keeps `.env`, `cloud.env`, local data and `node_modules`
out of the upload. The first run takes roughly 3–5 minutes per app. At the end it prints:

```text
Web app:           https://consumer-ui.<subdomain>.<region>.codeengine.appdomain.cloud
Primary registry:  https://registry-primary.<subdomain>.<region>.codeengine.appdomain.cloud
Backup registry:   https://registry-backup.<subdomain>.<region>.codeengine.appdomain.cloud
```

Run it again after code changes: `deploy/codeengine/deploy.sh` (everything) or
`deploy/codeengine/deploy.sh s2-stock` (one component). An update is a rolling update: the new
instance registers before the old one deregisters, so the service never leaves discovery.

All teammates who deploy must use the same `.env` keys (share them privately, not through GitHub);
a different `SERVICE_KEY` or token key pair would break registration and logins.

## 4. Check it

- Open the web app: **Discover** lists five services; **System status** shows both registries up.
- `deploy/codeengine/manage.sh status` lists the apps; `manage.sh logs s1-account` shows a log.

## 5. Demonstrate dynamic provisioning and failover on the cloud

| Command | What happens |
|---|---|
| `deploy/codeengine/manage.sh stop s5-analytics` | The app is deleted; its instance receives SIGTERM, deregisters from both registries and disappears from Discover immediately. Login, stocks, trading and the portfolio keep working. |
| `deploy/codeengine/manage.sh start s5-analytics` | Re-created from the same image (no rebuild, about 30 s). It registers and reappears. |
| `deploy/codeengine/manage.sh stop registry-primary` | Lookups time out on the primary once (2 s), then go to the backup automatically; trading continues. |
| `deploy/codeengine/manage.sh start registry-primary` | The new primary starts empty; services' heartbeats refill it within 10 s, and "not found" answers fall back to the backup meanwhile. |

## 6. Costs and cleaning up

Code Engine bills running instances by vCPU-seconds and GB-seconds. Because every app keeps one
instance running, eight apps at the default 0.25 vCPU / 0.5 GB use 2 vCPU and 4 GB around the clock.
Check your credits against the current Code Engine pricing, and:

- deploy at the smallest size: `CE_CPU=0.125 CE_MEMORY=0.25G deploy/codeengine/deploy.sh`;
- between demos run `manage.sh pause` (apps may scale to zero when idle) and `manage.sh resume` before
  using MockTrade again (services re-register within one heartbeat);
- when the course ends, `manage.sh delete`, and delete the database instance.

Each build stores an image in IBM Cloud Container Registry (free tier: 500 MB). After many rebuilds,
remove old images with `ibmcloud cr image-list` and `ibmcloud cr image-rm`.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| A service never appears in Discover | `manage.sh logs <app>`. "Missing required environment variable" means a secret is missing (rerun `deploy.sh`); "Registration … failed: HTTP 401" means the service key differs between apps. |
| "The database is not reachable right now" | Wrong `DATABASE_URL_*`, password or TLS setting in `cloud.env`; fix it and rerun `deploy.sh s1-account s4-portfolio`. The service keeps retrying meanwhile. |
| Browser console shows CORS errors | A service's `ALLOWED_ORIGINS` must be the web app's URL: rerun `deploy.sh <service>`. |
| Prices marked "possibly out of date" | The Alpha Vantage daily limit (25 requests) was reached; System status shows the count. Prices from the cache and the seed file keep MockTrade usable. |
| Logins stop working after a redeploy | The token key pair changed: everyone must use the same `.env` keys. |
