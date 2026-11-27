#!/usr/bin/env bash
# Deploys MockTrade to IBM Cloud Code Engine: one app per component (ASR1, ASR7), each built by Code
# Engine from this repository (no local Docker needed). Safe to run again: existing apps are updated.
#
# Once, before the first run:
#   ibmcloud login --sso                        # or: ibmcloud login --apikey @apikey.json
#   ibmcloud target -r us-south -g Default      # your region and resource group
#   ibmcloud plugin install code-engine -f
#   cp deploy/codeengine/cloud.env.example deploy/codeengine/cloud.env   # add the database URLs
#
# Usage:
#   deploy/codeengine/deploy.sh                 # everything, in dependency order
#   deploy/codeengine/deploy.sh s2-stock        # rebuild and redeploy one component
#
# Settings (environment variables): CE_PROJECT (mocktrade), CE_CPU (0.25), CE_MEMORY (0.5G),
# CE_MAX_SCALE for services (1). Registries are always exactly one instance each.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
. deploy/codeengine/common.sh

CLOUD_ENV="deploy/codeengine/cloud.env"
TARGETS=("$@")
[ ${#TARGETS[@]} -eq 0 ] && TARGETS=("${ALL_APPS[@]}")
for t in "${TARGETS[@]}"; do
  case " ${ALL_APPS[*]} " in *" $t "*) ;; *) fail "unknown component '$t'. Choose from: ${ALL_APPS[*]}" ;; esac
done

# Value of KEY in an env file, without surrounding quotes ("" if absent).
env_value() {
  local line
  line="$(grep -E "^$2=" "$1" 2>/dev/null | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%\"}"
  line="${line#\"}"
  printf '%s' "$line"
}

# ----- checks -----------------------------------------------------------------------------------
check_cli
[ -f .env ] || fail "no .env file: run npm run setup first (it creates the service key and token keys)."
[ -f "$CLOUD_ENV" ] || fail "no $CLOUD_ENV: copy $CLOUD_ENV.example and fill in the database URLs."

SERVICE_KEY="$(env_value .env SERVICE_KEY)"
JWT_PUBLIC_KEY="$(env_value .env JWT_PUBLIC_KEY)"
JWT_PRIVATE_KEY="$(env_value .env JWT_PRIVATE_KEY)"
AV_KEY="$(env_value "$CLOUD_ENV" ALPHA_VANTAGE_API_KEY)"
[ -n "$AV_KEY" ] || AV_KEY="$(env_value .env ALPHA_VANTAGE_API_KEY)"
DB_S1="$(env_value "$CLOUD_ENV" DATABASE_URL_S1)"
DB_S4="$(env_value "$CLOUD_ENV" DATABASE_URL_S4)"
DB_CA="$(env_value "$CLOUD_ENV" DATABASE_CA_CERT)"
DB_SSL="$(env_value "$CLOUD_ENV" DATABASE_SSL)"
[ -n "$SERVICE_KEY" ] && [ -n "$JWT_PUBLIC_KEY" ] && [ -n "$JWT_PRIVATE_KEY" ] || fail ".env is missing SERVICE_KEY or the JWT keys."
case "$DB_S1$DB_S4" in *CHANGE_ME*|"") fail "set DATABASE_URL_S1 and DATABASE_URL_S4 in $CLOUD_ENV." ;; esac

# ----- project ----------------------------------------------------------------------------------
say "Code Engine project: $PROJECT"
if ! ibmcloud ce project select --name "$PROJECT" >/dev/null 2>&1; then
  ibmcloud ce project create --name "$PROJECT"
  ibmcloud ce project select --name "$PROJECT"
fi

# ----- secrets (kept out of the code and out of GitHub, PR2 Section 9.2) ------------------------
# Values go through a private temporary file so they never appear on a command line.
upsert_secret() { # name KEY=VALUE...
  local name="$1" file
  shift
  file="$(mktemp)"
  chmod 600 "$file"
  printf '%s\n' "$@" > "$file"
  if ibmcloud ce secret get --name "$name" >/dev/null 2>&1; then
    ibmcloud ce secret update --name "$name" --from-env-file "$file" >/dev/null
  else
    ibmcloud ce secret create --name "$name" --from-env-file "$file" >/dev/null
  fi
  rm -f "$file"
  echo "  secret $name is up to date"
}

say "Secrets"
upsert_secret mocktrade-shared "SERVICE_KEY=$SERVICE_KEY" "JWT_PUBLIC_KEY=$JWT_PUBLIC_KEY"
db_tls=()
[ -n "$DB_CA" ] && db_tls+=("DATABASE_CA_CERT=$DB_CA")
[ -n "$DB_SSL" ] && db_tls+=("DATABASE_SSL=$DB_SSL")
upsert_secret mocktrade-s1 "JWT_PRIVATE_KEY=$JWT_PRIVATE_KEY" "DATABASE_URL=$DB_S1" ${db_tls[@]+"${db_tls[@]}"}
upsert_secret mocktrade-s4 "DATABASE_URL=$DB_S4" ${db_tls[@]+"${db_tls[@]}"}
upsert_secret mocktrade-s2 "ALPHA_VANTAGE_API_KEY=$AV_KEY"

# ----- apps, in dependency order: registries, then the web app, then the services -----------------
deploy_app() { # name
  local name="$1"
  flags_for "$name"
  local build=(--build-source . --build-dockerfile "$name/Dockerfile")
  [ "${name%%-*}" = registry ] && build=(--build-source . --build-dockerfile registry/Dockerfile)
  if app_exists "$name"; then
    say "Updating $name (Code Engine builds the image; a few minutes)"
    ibmcloud ce app update --name "$name" "${build[@]}" "${RUN_FLAGS[@]}"
  else
    say "Creating $name (Code Engine builds the image; a few minutes)"
    ibmcloud ce app create --name "$name" "${build[@]}" "${RUN_FLAGS[@]}" ${CREATE_FLAGS[@]+"${CREATE_FLAGS[@]}"}
  fi
}

for name in "${ALL_APPS[@]}"; do
  for t in "${TARGETS[@]}"; do [ "$t" = "$name" ] && deploy_app "$name"; done
done

# ----- check ------------------------------------------------------------------------------------
PRIMARY_URL="$(app_url registry-primary)"
say "Waiting for the services to register with the primary registry"
count=0
for _ in $(seq 1 30); do
  count="$(curl -fsS "$PRIMARY_URL/services" 2>/dev/null | grep -o '"name":"[a-z0-9-]*"' | sort -u | wc -l | tr -d ' ' || true)"
  [ "${count:-0}" -ge 5 ] && break
  sleep 5
done
echo "  ${count:-0} of 5 services registered"

say "MockTrade is deployed"
echo "  Web app:           $(app_url consumer-ui)"
echo "  Primary registry:  $PRIMARY_URL"
echo "  Backup registry:   $(app_url registry-backup)"
echo
echo "Running apps use credits even when idle. Pause with: deploy/codeengine/manage.sh pause"
