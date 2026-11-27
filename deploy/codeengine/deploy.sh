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
# The image lives in a Container Registry namespace in the registry region next to the Code Engine
# region, pushed and pulled with a service ID that may use only that namespace. (Left to choose by
# itself, Code Engine may pick a registry on another continent, which slows every start from zero.)
icr_for_region() { # Code Engine region -> "registry-region private-server"
  case "$1" in
    us-south | us-east) echo "us-south private.us.icr.io" ;;
    ca-tor) echo "ca-tor private.ca.icr.io" ;;
    br-sao) echo "br-sao private.br.icr.io" ;;
    eu-gb) echo "uk-south private.uk.icr.io" ;;
    eu-de) echo "eu-central private.de.icr.io" ;;
    eu-es) echo "eu-es private.es.icr.io" ;;
    jp-tok) echo "ap-north private.jp.icr.io" ;;
    jp-osa) echo "jp-osa private.jp2.icr.io" ;;
    au-syd) echo "ap-south private.au.icr.io" ;;
  esac
}

create_build() {
  local target region group icr server ns secret key attempt flags=()
  target="$(ibmcloud target --output json)"
  region="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).region?.name ?? "")' "$target")"
  group="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).resource_group?.name ?? "")' "$target")"
  read -r icr server <<<"$(icr_for_region "$region")"
  if [ -n "${icr:-}" ]; then
    ibmcloud cr region-set "$icr" >/dev/null
    ns="$(ibmcloud cr namespace-list 2>/dev/null | grep -E '^mocktrade-' | head -n 1 || true)"
    if [ -z "$ns" ]; then
      ns="mocktrade-$(openssl rand -hex 3)"
      ibmcloud cr namespace-add ${group:+-g "$group"} "$ns" >/dev/null
    fi
    secret="icr-$ns"
    echo "  image registry: $server/$ns"
    if ! ibmcloud ce registry get --name "$secret" >/dev/null 2>&1; then
      ibmcloud iam service-id mocktrade-images >/dev/null 2>&1 ||
        ibmcloud iam service-id-create mocktrade-images --description "Code Engine pushes and pulls MockTrade images" >/dev/null
      ibmcloud iam service-policy-create mocktrade-images --roles Reader,Writer --service-name container-registry \
        --region "$icr" --resource-type namespace --resource "$ns" >/dev/null
      key="$(mktemp)"
      chmod 600 "$key"
      ibmcloud iam service-api-key-create "mocktrade-images-$ns" mocktrade-images --file "$key" >/dev/null
      ibmcloud ce registry create --name "$secret" --server "$server" --username iamapikey --password-from-json-file "$key" >/dev/null
      rm -f "$key"
    fi
    flags=(--image "$server/$ns/mocktrade" --registry-secret "$secret")
  fi
  # .ceignore keeps .env, cloud.env, local data and node_modules out of the uploaded source.
  # A brand-new project can refuse its first build for a few seconds while permissions propagate.
  for attempt in 1 2 3 4 5; do
    if ibmcloud ce build create --name "$BUILD_NAME" --build-type local --strategy dockerfile \
      --dockerfile deploy/codeengine/Dockerfile --size "${CE_BUILD_SIZE:-medium}" --timeout 1200 ${flags[@]+"${flags[@]}"} >/dev/null; then
      return 0
    fi
    [ "$attempt" = 5 ] || { echo "  the new project is not ready for builds yet; retrying in 15 s"; sleep 15; }
  done
  fail "could not create the build configuration $BUILD_NAME."
}

build_image() {
  local base secret tag run
  ibmcloud ce build get --name "$BUILD_NAME" >/dev/null 2>&1 || create_build
  ibmcloud ce build get --name "$BUILD_NAME" --output json > "$STATE_DIR/build.json"
  read -r base secret <<<"$(node "$JSON_TOOL" build-output "$STATE_DIR/build.json")"
  [ -n "${base:-}" ] || fail "could not read the image name of build $BUILD_NAME (see $STATE_DIR/build.json)."
  case "${base##*/}" in *:*) base="${base%:*}" ;; esac # drop the tag; every build gets its own
  tag="$(date -u +%Y%m%d-%H%M%S)"
  run="$BUILD_NAME-$tag"
  say "Building the image (Code Engine builds it from this folder: about 1-3 minutes)"
  ibmcloud ce buildrun submit --build "$BUILD_NAME" --name "$run" --source . --image "$base:$tag" --wait --wait-timeout 1500
  remember_image "$base:$tag" "${secret:-}"
}

if [ "$BUILD" = 1 ]; then
  build_image
fi
read -r IMAGE SECRET <<<"$(saved_image)"
[ -n "${IMAGE:-}" ] || fail "no image yet: run deploy/codeengine/deploy.sh without --no-build."

# ----- apps: registries first, then the web app and the services --------------------------------
say "Apps ($MODE, $CPU vCPU / $MEMORY each) from $IMAGE"
deploy_apps "$IMAGE" "${SECRET:-}" "${TARGETS[@]}"
report_deployment
