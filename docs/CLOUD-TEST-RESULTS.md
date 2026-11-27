# Cloud test results (IBM Cloud Code Engine)

Run on 2026-11-27 against the deployment in Code Engine project `mocktrade`, region `us-east`
(Washington DC), with PostgreSQL on Neon (AWS `us-east-1`). Eight apps, each 0.125 vCPU and 0.25 GB,
scale-to-zero (min 0, max 1 instance), all from one image built by Code Engine:
`private.us.icr.io/mocktrade-g17-6f3daf/mocktrade:20261127-223144` (68 MB).

| | URL |
|---|---|
| Web app | <https://consumer-ui.2hpjgngdrrzm.us-east.codeengine.appdomain.cloud> |
| Primary registry | <https://registry-primary.2hpjgngdrrzm.us-east.codeengine.appdomain.cloud> |
| Backup registry | <https://registry-backup.2hpjgngdrrzm.us-east.codeengine.appdomain.cloud> |

The web app was driven with headless Chrome; screenshots are in [screenshots/cloud](screenshots/cloud/).

## Deployment

| Step | Result |
|---|---|
| `deploy/codeengine/deploy.sh` (first run) | Project, 4 secrets, image build and 8 apps; 5 of 5 services registered with the primary registry |
| Image build (upload, `npm ci` for 7 packages, Vite build, push) | About 45 s from submitting the build to the first app being created |
| Image pull on a machine that did not have it | 5.9 s (from the app's events) |
| Wake at the end of the deployment | All 7 components answered in 2.0 s and the services were registered |
| Redeploy of one app with the last image (`deploy.sh --no-build s5-analytics`) | 48 s, rolling update |
| Warning events (out-of-memory, crash loops) on any app | None; only the usual readiness probe failure while each instance starts |

## Functions (browser walkthrough)

All 12 steps passed: Discover lists 5 services; search narrows to one and a click opens its page;
create an account; set a starting balance; AAPL details with a **live Alpha Vantage price ($358.54)**;
buy 5 AAPL and 3 MSFT; an overspend is rejected; portfolio; analytics; system status with both
registries up and both databases up.

| Screenshot | Shows |
|---|---|
| [01-discover](screenshots/cloud/01-discover.png) | The five services with their Code Engine URLs and heartbeats, answered by the primary registry, live updates on |
| [05-stock-detail](screenshots/cloud/05-stock-detail.png) | S2 with a live price |
| [06-trade-done](screenshots/cloud/06-trade-done.png), [07-trade-rejected](screenshots/cloud/07-trade-rejected.png) | S3 trade and an overspend refused |
| [08-portfolio](screenshots/cloud/08-portfolio.png), [09-analytics](screenshots/cloud/09-analytics.png) | S4 holdings and value, S5 returns and allocation |
| [10-status](screenshots/cloud/10-status.png) | Both registries' live lists, every service running, databases up, Alpha Vantage 2/25 |

## Dynamic provisioning and failover

With the web app open (Discover subscribed to the registries' change events):

| Test | Result |
|---|---|
| `manage.sh stop s5-analytics` (app deleted) | S5 deregistered ("deregistered (planned shutdown)") and disappeared from Discover by itself, 33–35 s after the delete command. Code Engine lets an instance finish its requests for about 30 s before it sends SIGTERM; the deregistration itself is immediate. [11](screenshots/cloud/11-s5-stopped-discover.png) |
| Analytics and Portfolio with S5 down | Analytics: "Analytics is temporarily unavailable"; Portfolio worked. [12](screenshots/cloud/12-s5-down-analytics.png) |
| `manage.sh start s5-analytics` | Back in Discover 19 s after the command, including creating the app |
| `manage.sh stop registry-primary` | Discover: "Answered by the backup registry (primary unavailable)", all 5 services listed. [13](screenshots/cloud/13-primary-down-backup-answers.png) |
| Trade with the primary registry gone | Bought 1 AAPL in 630 ms (S3 found S2 and S4 through the backup). [14](screenshots/cloud/14-trade-with-primary-down.png) |
| `manage.sh start registry-primary` | The new, empty primary listed all 5 services again 4.3 s after it started (heartbeats with the full entry, failed writes retried every 2 s); Discover showed "Primary registry just restarted: its list was merged with the backup's". [15](screenshots/cloud/15-primary-back.png) |

## Scale-to-zero

| Test | Result |
|---|---|
| Nobody using MockTrade | Every app scaled to zero instances by itself (watched through the Code Engine API, which does not wake apps): all 8 apps at 0 about 7 minutes after monitoring began, with a visitor still on the site at the start |
| Next visit after an idle period | All apps started again on the visit (new instances at 22:44:51–53 UTC, both registries included) and the services registered; the visitor then logged in, traded and viewed analytics |
| `manage.sh shutdown` | 12 s; no app left in the project; the web address answers 404 |
| `manage.sh startup` | 55 s; all 8 apps re-created from the same image at the same addresses; 5 of 5 services registered |
| Data after shutdown and startup | A test account created before the shutdown logged in, and its portfolio was unchanged (cash $8,655.76, 1 AAPL, 2 MSFT, 2 trades) |

## Cost

`ibmcloud billing account-usage` showed no billable usage for November 2026 after the deployment and
these tests (usage can take a few hours to appear). The Container Registry is on the Free plan
(hard limits: 512 MB storage, 5 GB public pull traffic; Code Engine pulls over the private network).
