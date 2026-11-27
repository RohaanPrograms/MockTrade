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
DEPLOY_CONFIG="mocktrade-deploy" # configmap in the project: the image the apps run (shared by teammates)
STATE_DIR=".data/codeengine"     # local copy of the same, plus scratch files (gitignored)
ALL_APPS=(registry-primary registry-backup consumer-ui s1-account s2-stock s3-trading s4-portfolio s5-analytics)
SERVICE_APPS=(s1-account s2-stock s3-trading s4-portfolio s5-analytics)
JSON_TOOL="deploy/codeengine/json-tool.js"
ONLY_MISSING=0 # 1: deploy_app creates missing apps and leaves running ones alone (manage.sh startup)

# The CLI may be unpacked in ~/.local/bin without being on PATH (docs/DEPLOYMENT.md, step 1).
if ! command -v ibmcloud >/dev/null 2>&1 && [ -x "$HOME/.local/bin/ibmcloud" ]; then PATH="$HOME/.local/bin:$PATH"; fi

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

check_cli() {
  command -v ibmcloud >/dev/null || fail "the IBM Cloud CLI is not installed (see docs/DEPLOYMENT.md)."
  ibmcloud ce help >/dev/null 2>&1 || fail "the Code Engine plugin is missing: ibmcloud plugin install code-engine -f"
  ibmcloud target 2>/dev/null | grep -q '^User:' || fail "not logged in to IBM Cloud. Run: ibmcloud login --sso -r us-east -g Default"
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
  primary="$(app_url registry-primary)" || fail "the primary registry app is missing: deploy/codeengine/manage.sh start registry-primary"
  backup="$(app_url registry-backup)" || fail "the backup registry app is missing: deploy/codeengine/manage.sh start registry-backup"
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

# Records the image the apps run, locally and in the project (so teammates' machines find it too).
remember_image() { # image registry-secret
  local values=(--from-literal "IMAGE=$1" --from-literal "REGISTRY_SECRET=$2")
  printf '%s %s\n' "$1" "$2" > "$STATE_DIR/image"
  ibmcloud ce configmap update --name "$DEPLOY_CONFIG" "${values[@]}" >/dev/null 2>&1 ||
    ibmcloud ce configmap create --name "$DEPLOY_CONFIG" "${values[@]}" >/dev/null
}

# "IMAGE REGISTRY_SECRET" the apps run: from the project's record, a local copy, or a running app.
saved_image() {
  local file="$STATE_DIR/deploy-config.json" app
  if ibmcloud ce configmap get --name "$DEPLOY_CONFIG" --output json > "$file" 2>/dev/null; then
    node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).data || {}; if (d.IMAGE) console.log(`${d.IMAGE} ${d.REGISTRY_SECRET || ""}`.trim())' "$file"
    return
  fi
  if [ -s "$STATE_DIR/image" ]; then
    cat "$STATE_DIR/image"
    return
  fi
  for app in "${ALL_APPS[@]}"; do
    if ibmcloud ce app get --name "$app" --output json > "$STATE_DIR/app.json" 2>/dev/null; then
      node "$JSON_TOOL" app-image "$STATE_DIR/app.json"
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

# Creates (or, unless ONLY_MISSING=1, updates) one app from the image, without waiting.
deploy_app() { # name image registry-secret
  local name="$1" image=(--image "$2")
  [ -n "${3:-}" ] && image+=(--registry-secret "$3")
  if app_exists "$name"; then
    if [ "$ONLY_MISSING" = 1 ]; then
      echo "  $name is already deployed"
      return
    fi
    flags_for "$name"
    echo "  updating $name"
    ibmcloud ce app update --name "$name" "${image[@]}" "${RUN_FLAGS[@]}" --no-wait >/dev/null
  else
    flags_for "$name"
    echo "  creating $name"
    ibmcloud ce app create --name "$name" "${image[@]}" "${RUN_FLAGS[@]}" ${CREATE_FLAGS[@]+"${CREATE_FLAGS[@]}"} --no-wait >/dev/null
  fi
}

# Deploys the named apps in dependency order: registries first (the others need their URLs), then the
# web app and the services, each group in parallel.
deploy_apps() { # image registry-secret app...
  local image="$1" secret="$2" app wanted first=() second=()
  shift 2
  wanted=" $* "
  for app in registry-primary registry-backup; do
    case "$wanted" in *" $app "*) deploy_app "$app" "$image" "$secret"; first+=("$app") ;; esac
  done
  [ ${#first[@]} -eq 0 ] || wait_until_ready "${first[@]}"
  for app in consumer-ui "${SERVICE_APPS[@]}"; do
    case "$wanted" in *" $app "*) deploy_app "$app" "$image" "$secret"; second+=("$app") ;; esac
  done
  [ ${#second[@]} -eq 0 ] || wait_until_ready "${second[@]}"
}

# Wakes everything once through the web app, then shows what registered and where MockTrade is.
report_deployment() {
  local primary ui count
  primary="$(app_url registry-primary)"
  ui="$(app_url consumer-ui)"
  say "Checking that the services registered"
  # The same request the web app sends when someone opens it: starts any app that already scaled to
  # zero and waits until the services are listed again.
  curl -fsS --max-time 90 "$ui/api/wake" > "$STATE_DIR/wake.json" 2>/dev/null || true
  count="$(curl -fsS --max-time 10 "$primary/services" 2>/dev/null | grep -o '"name":"[a-z0-9-]*"' | sort -u | wc -l | tr -d ' ' || true)"
  echo "  ${count:-0} of 5 services registered with the primary registry"
  say "MockTrade is running"
  echo "  Web app:           $ui"
  echo "  Primary registry:  $primary"
  echo "  Backup registry:   $(app_url registry-backup)"
  echo
  if [ "$MODE" = scale-to-zero ]; then
    echo "Every app stops about a minute after nobody is using MockTrade (no cost while idle). Opening the"
    echo "web app starts them again in 10-20 seconds. Before a demo: deploy/codeengine/manage.sh wake"
  else
    echo "always-on: the apps run (and use the free tier) around the clock. Switch back with:"
    echo "  deploy/codeengine/manage.sh scale-to-zero"
  fi
}
