# Shared by deploy.sh and manage.sh (sourced, not run).

PROJECT="${CE_PROJECT:-mocktrade}"
CPU="${CE_CPU:-0.25}"
MEMORY="${CE_MEMORY:-0.5G}"
MAX_SCALE="${CE_MAX_SCALE:-1}"
ALL_APPS=(registry-primary registry-backup consumer-ui s1-account s2-stock s3-trading s4-portfolio s5-analytics)

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

check_cli() {
  command -v ibmcloud >/dev/null || fail "the IBM Cloud CLI is not installed (see docs/DEPLOYMENT.md)."
  ibmcloud ce help >/dev/null 2>&1 || fail "the Code Engine plugin is missing: ibmcloud plugin install code-engine -f"
  ibmcloud target >/dev/null 2>&1 || fail "not logged in: run ibmcloud login --sso, then ibmcloud target -r <region> -g <resource group>"
}

app_exists() { ibmcloud ce app get --name "$1" >/dev/null 2>&1; }
app_url() { ibmcloud ce app get --name "$1" --output url; }

# Sets CREATE_FLAGS (secret references, used only on create) and RUN_FLAGS (environment and scaling)
# for one app. Every app keeps at least one instance (min-scale 1): an app scaled to zero would stop
# sending heartbeats and drop out of the registry (PR2 Section 6.2, ASR7).
flags_for() {
  local name="$1" primary backup ui
  CREATE_FLAGS=(--env-from-secret mocktrade-shared)
  RUN_FLAGS=(--cpu "$CPU" --memory "$MEMORY" --port 8080 --min-scale 1)
  case "$name" in
    registry-primary | registry-backup)
      # Search and lookup are public data, so any origin may read; writes need the service key.
      RUN_FLAGS+=(--max-scale 1 --request-timeout 600 --env "REGISTRY_ROLE=${name#registry-}" --env 'ALLOWED_ORIGINS=*')
      return
      ;;
  esac
  primary="$(app_url registry-primary)" || fail "deploy the registries first (deploy/codeengine/deploy.sh)."
  backup="$(app_url registry-backup)" || fail "deploy the registries first (deploy/codeengine/deploy.sh)."
  RUN_FLAGS+=(--env "REGISTRY_PRIMARY_URL=$primary" --env "REGISTRY_BACKUP_URL=$backup")
  if [ "$name" = consumer-ui ]; then
    CREATE_FLAGS=()
    RUN_FLAGS+=(--max-scale 1)
    return
  fi
  ui="$(app_url consumer-ui)" || fail "deploy consumer-ui first (deploy/codeengine/deploy.sh)."
  # Browsers may call services only from the web app's address (CORS, PR2 Section 9.2).
  RUN_FLAGS+=(--env "ALLOWED_ORIGINS=$ui" --max-scale "$MAX_SCALE")
  case "$name" in
    s1-account) CREATE_FLAGS+=(--env-from-secret mocktrade-s1) ;;
    s2-stock) CREATE_FLAGS+=(--env-from-secret mocktrade-s2) ;;
    s4-portfolio) CREATE_FLAGS+=(--env-from-secret mocktrade-s4) ;;
  esac
}
