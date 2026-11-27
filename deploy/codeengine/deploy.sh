#!/usr/bin/env bash
# Deploys MockTrade to IBM Cloud Code Engine: one app per component (ASR1, ASR7). Code Engine builds one
# image from this repository (no local Docker needed) and runs it as eight separate apps. By default
# every app scales to zero when nobody is using MockTrade, so an idle deployment costs nothing, and the
# web app starts them again when someone opens it. Safe to run again: existing apps are updated.
#
# Once, before the first run:
#   ibmcloud login --sso                        # or: ibmcloud login --apikey @apikey.json
#   ibmcloud target -r us-east -g Default       # your region and resource group
#   ibmcloud plugin install code-engine -f
#   cp deploy/codeengine/cloud.env.example deploy/codeengine/cloud.env   # add the database URLs
#
# Usage:
#   deploy/codeengine/deploy.sh                       # build, then create or update every app
#   deploy/codeengine/deploy.sh s2-stock              # build, then update one component
#   deploy/codeengine/deploy.sh --no-build s2-stock   # apply settings again with the last image
#
# Settings (environment variables): CE_PROJECT (mocktrade), CE_MODE (scale-to-zero | always-on),
# CE_CPU (0.125), CE_MEMORY (0.25G), CE_MAX_SCALE for services (1), CE_BUILD_SIZE (medium).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
. deploy/codeengine/common.sh

CLOUD_ENV="deploy/codeengine/cloud.env"
BUILD=1
TARGETS=()
for arg in "$@"; do
  case "$arg" in
    --no-build) BUILD=0 ;;
    -*) fail "unknown option $arg" ;;
    *) TARGETS+=("$arg") ;;
  esac
done
[ ${#TARGETS[@]} -eq 0 ] && TARGETS=("${ALL_APPS[@]}")
for t in "${TARGETS[@]}"; do
  case " ${ALL_APPS[*]} " in *" $t "*) ;; *) fail "unknown component '$t'. Choose from: ${ALL_APPS[*]}" ;; esac
done
selected() { local t; for t in "${TARGETS[@]}"; do [ "$t" = "$1" ] && return 0; done; return 1; }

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

# ----- image: built once by Code Engine from this folder, run by all eight apps ------------------
build_image() {
  local base secret tag run
  if ! ibmcloud ce build get --name "$BUILD_NAME" >/dev/null 2>&1; then
    # No --image: Code Engine picks a Container Registry namespace in this account and creates the
    # registry secret itself. .ceignore keeps .env, cloud.env, local data and node_modules out.
    ibmcloud ce build create --name "$BUILD_NAME" --build-type local --strategy dockerfile \
      --dockerfile deploy/codeengine/Dockerfile --size "${CE_BUILD_SIZE:-medium}" --timeout 1200 >/dev/null
  fi
  ibmcloud ce build get --name "$BUILD_NAME" --output json > "$STATE_DIR/build.json"
  read -r base secret <<<"$(node "$JSON_TOOL" build-output "$STATE_DIR/build.json")"
  [ -n "${base:-}" ] || fail "could not read the image name of build $BUILD_NAME (see $STATE_DIR/build.json)."
  case "${base##*/}" in *:*) base="${base%:*}" ;; esac # drop the tag; every build gets its own
  tag="$(date -u +%Y%m%d-%H%M%S)"
  run="$BUILD_NAME-$tag"
  say "Building the image (Code Engine builds it from this folder: about 3-6 minutes)"
  ibmcloud ce buildrun submit --build "$BUILD_NAME" --name "$run" --source . --image "$base:$tag" --wait --wait-timeout 1500
  printf '%s %s\n' "$base:$tag" "${secret:-}" > "$STATE_DIR/image"
}

if [ "$BUILD" = 1 ]; then
  build_image
fi
read -r IMAGE SECRET <<<"$(saved_image)"
[ -n "${IMAGE:-}" ] || fail "no image yet: run deploy/codeengine/deploy.sh without --no-build."

# ----- apps: registries first, then the web app and the services --------------------------------
deploy_app() { # name: create or update, without waiting
  local name="$1"
  flags_for "$name"
  local image=(--image "$IMAGE")
  [ -n "${SECRET:-}" ] && image+=(--registry-secret "$SECRET")
  if app_exists "$name"; then
    echo "  updating $name"
    ibmcloud ce app update --name "$name" "${image[@]}" "${RUN_FLAGS[@]}" --no-wait >/dev/null
  else
    echo "  creating $name"
    ibmcloud ce app create --name "$name" "${image[@]}" "${RUN_FLAGS[@]}" ${CREATE_FLAGS[@]+"${CREATE_FLAGS[@]}"} --no-wait >/dev/null
  fi
}

say "Apps ($MODE, $CPU vCPU / $MEMORY each) from $IMAGE"
first_wave=()
for app in registry-primary registry-backup; do
  if selected "$app"; then deploy_app "$app"; first_wave+=("$app"); fi
done
[ ${#first_wave[@]} -eq 0 ] || wait_until_ready "${first_wave[@]}"
second_wave=()
for app in consumer-ui "${SERVICE_APPS[@]}"; do
  if selected "$app"; then deploy_app "$app"; second_wave+=("$app"); fi
done
[ ${#second_wave[@]} -eq 0 ] || wait_until_ready "${second_wave[@]}"

# ----- check ------------------------------------------------------------------------------------
PRIMARY_URL="$(app_url registry-primary)"
UI_URL="$(app_url consumer-ui)"
say "Checking that the services registered"
# The same request the web app sends when someone opens it: starts any app that already scaled to
# zero and waits until the services are listed again.
curl -fsS --max-time 90 "$UI_URL/api/wake" > "$STATE_DIR/wake.json" 2>/dev/null || true
count="$(curl -fsS --max-time 10 "$PRIMARY_URL/services" 2>/dev/null | grep -o '"name":"[a-z0-9-]*"' | sort -u | wc -l | tr -d ' ' || true)"
echo "  ${count:-0} of 5 services registered with the primary registry"

say "MockTrade is deployed"
echo "  Web app:           $UI_URL"
echo "  Primary registry:  $PRIMARY_URL"
echo "  Backup registry:   $(app_url registry-backup)"
echo
if [ "$MODE" = scale-to-zero ]; then
  echo "Every app stops about a minute after nobody is using MockTrade (no cost while idle). Opening the"
  echo "web app starts them again in 10-20 seconds. Before a demo: deploy/codeengine/manage.sh wake"
else
  echo "always-on: the apps run (and use the free tier) around the clock. Switch back with:"
  echo "  deploy/codeengine/manage.sh scale-to-zero"
fi
