# Shared by deploy.sh and manage.sh (sourced, not run).

PROJECT="${CE_PROJECT:-mocktrade}"
# The smallest instance size: eight apps use 1 vCPU and 2 GB in total while MockTrade is in use.
CPU="${CE_CPU:-0.125}"
MEMORY="${CE_MEMORY:-0.25G}"
# scale-to-zero (default): every app stops about a minute after nobody is using MockTrade, so an idle
#   deployment costs nothing; the web app starts the apps again when someone opens it (10-20 s).
# always-on: one instance of every app runs all the time. No start-up pause, but the eight apps use
#   the whole monthly free tier in about 28 hours (see docs/DEPLOYMENT.md, "Costs").
MODE="${CE_MODE:-scale-to-zero}"
MAX_SCALE="${CE_MAX_SCALE:-1}"
BUILD_NAME="mocktrade-image"
STATE_DIR=".data/codeengine" # last built image, saved apps (gitignored)
ALL_APPS=(registry-primary registry-backup consumer-ui s1-account s2-stock s3-trading s4-portfolio s5-analytics)
SERVICE_APPS=(s1-account s2-stock s3-trading s4-portfolio s5-analytics)
JSON_TOOL="deploy/codeengine/json-tool.js"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

check_cli() {
  command -v ibmcloud >/dev/null || fail "the IBM Cloud CLI is not installed (see docs/DEPLOYMENT.md)."
  ibmcloud ce help >/dev/null 2>&1 || fail "the Code Engine plugin is missing: ibmcloud plugin install code-engine -f"
  ibmcloud target >/dev/null 2>&1 || fail "not logged in: run ibmcloud login --sso, then ibmcloud target -r <region> -g <resource group>"
  case "$MODE" in scale-to-zero | always-on) ;; *) fail "CE_MODE must be scale-to-zero or always-on." ;; esac
  mkdir -p "$STATE_DIR"
}

app_exists() { ibmcloud ce app get --name "$1" >/dev/null 2>&1; }
app_url() { ibmcloud ce app get --name "$1" --output url; }
# Every app in a project has the URL https://<app>.<project subdomain>.<region domain>, so the other
# apps' URLs follow from the primary registry's, even before those apps exist.
url_of() { local primary; primary="$(app_url registry-primary)" || return 1; printf '%s' "${primary/registry-primary/$1}"; }
component_of() { case "$1" in registry-*) echo registry ;; *) echo "$1" ;; esac; }
min_scale() { if [ "$MODE" = always-on ]; then echo 1; else echo 0; fi; }

# Sets CREATE_FLAGS (secret references, used only on create) and RUN_FLAGS (environment and scaling)
# for one app. All apps run the same image; COMPONENT chooses what each one starts.
flags_for() {
  local name="$1" primary backup
  CREATE_FLAGS=(--env-from-secret mocktrade-shared)
  RUN_FLAGS=(--cpu "$CPU" --memory "$MEMORY" --port 8080 --min-scale "$(min_scale)" --env "COMPONENT=$(component_of "$name")")
  case "$name" in
    registry-primary | registry-backup)
      # Exactly one instance (the list is in memory). Search and lookup are public; writes need the
      # service key. The long request timeout keeps the browsers' event streams open.
      RUN_FLAGS+=(--max-scale 1 --request-timeout 600 --env "REGISTRY_ROLE=${name#registry-}" --env 'ALLOWED_ORIGINS=*')
      return
      ;;
  esac
  primary="$(app_url registry-primary)" || fail "deploy the registries first (deploy/codeengine/deploy.sh)."
  backup="$(app_url registry-backup)" || fail "deploy the registries first (deploy/codeengine/deploy.sh)."
  RUN_FLAGS+=(--env "REGISTRY_PRIMARY_URL=$primary" --env "REGISTRY_BACKUP_URL=$backup")
  if [ "$name" = consumer-ui ]; then
    # The web app starts the registries and these services when someone opens it (consumer-ui/waker.js).
    CREATE_FLAGS=()
    RUN_FLAGS+=(--max-scale 1 --env "WAKE_APPS=$(IFS=,; echo "${SERVICE_APPS[*]}")")
    return
  fi
  # Browsers may call services only from the web app's address (CORS, PR2 Section 9.2).
  RUN_FLAGS+=(--env "ALLOWED_ORIGINS=$(url_of consumer-ui)" --max-scale "$MAX_SCALE")
  case "$name" in
    s1-account) CREATE_FLAGS+=(--env-from-secret mocktrade-s1) ;;
    s2-stock) CREATE_FLAGS+=(--env-from-secret mocktrade-s2) ;;
    s4-portfolio) CREATE_FLAGS+=(--env-from-secret mocktrade-s4) ;;
  esac
}

# The image the apps run: from the last build (saved by deploy.sh) or, failing that, from a running app.
saved_image() {
  if [ -s "$STATE_DIR/image" ]; then
    cat "$STATE_DIR/image"
    return
  fi
  local app file
  for app in "${ALL_APPS[@]}"; do
    file="$STATE_DIR/app.json"
    if ibmcloud ce app get --name "$app" --output json > "$file" 2>/dev/null; then
      node "$JSON_TOOL" app-image "$file"
      return
    fi
  done
}

# Waits until every named app is ready (at most about 10 minutes).
wait_until_ready() {
  local pending="$*" file="$STATE_DIR/apps.json"
  for _ in $(seq 1 120); do
    ibmcloud ce app list --output json > "$file" 2>/dev/null || true
    # shellcheck disable=SC2086
    pending="$(node "$JSON_TOOL" not-ready "$file" $pending 2>/dev/null || echo "$pending")"
    [ -z "$pending" ] && return 0
    sleep 5
  done
  echo "  still not ready: $pending (see: deploy/codeengine/manage.sh logs <app>)"
  return 1
}
