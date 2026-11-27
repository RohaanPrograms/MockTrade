#!/usr/bin/env bash
# Day-to-day operations for the Code Engine deployment.
#
#   manage.sh status                 apps, URLs and instances
#   manage.sh logs s2-stock          recent logs of one app
#   manage.sh stop s5-analytics      demo: remove a service. The app is deleted, its instance gets
#                                    SIGTERM and deregisters from both registries at once.
#   manage.sh start s5-analytics     demo: bring it back from the same image (no rebuild); it registers again
#   manage.sh pause                  save credits: let every app scale to zero when idle
#   manage.sh resume                 run again (services re-register within one heartbeat)
#   manage.sh delete                 delete every MockTrade app (secrets and project stay)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
. deploy/codeengine/common.sh
check_cli
ibmcloud ce project select --name "$PROJECT" >/dev/null || fail "project $PROJECT not found; run deploy.sh first."

STATE_DIR="$ROOT/.data/codeengine" # remembers the image of a stopped app (gitignored)
mkdir -p "$STATE_DIR"

# Finds the first value of a key anywhere in the app's JSON description.
json_find() { # file key
  node -e '
    const data = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const find = (o, k) => {
      if (!o || typeof o !== "object") return null;
      if (o[k]) return o[k];
      for (const v of Object.values(o)) { const r = find(v, k); if (r) return r; }
      return null;
    };
    const value = find(data, process.argv[2]);
    process.stdout.write(typeof value === "string" ? value : value?.[0]?.name ?? "");
  ' "$1" "$2"
}

case "${1:-status}" in
  status)
    ibmcloud ce app list
    ;;
  logs)
    ibmcloud ce app logs --name "${2:?usage: manage.sh logs <app>}" --tail 100
    ;;
  stop)
    app="${2:?usage: manage.sh stop <app>}"
    ibmcloud ce app get --name "$app" --output json > "$STATE_DIR/$app.json"
    ibmcloud ce app delete --name "$app" --force --wait
    echo "Stopped $app. It deregistered on shutdown; bring it back with: manage.sh start $app"
    ;;
  start)
    app="${2:?usage: manage.sh start <app>}"
    if app_exists "$app"; then
      echo "$app is already running"
      exit 0
    fi
    [ -f "$STATE_DIR/$app.json" ] || fail "no saved image for $app; redeploy it with deploy/codeengine/deploy.sh $app"
    image="$(json_find "$STATE_DIR/$app.json" image)"
    pull_secret="$(json_find "$STATE_DIR/$app.json" imagePullSecrets)"
    [ -n "$image" ] || fail "could not read the image of $app; redeploy it with deploy/codeengine/deploy.sh $app"
    flags_for "$app"
    say "Starting $app from $image"
    ibmcloud ce app create --name "$app" --image "$image" ${pull_secret:+--registry-secret "$pull_secret"} "${RUN_FLAGS[@]}" ${CREATE_FLAGS[@]+"${CREATE_FLAGS[@]}"}
    ;;
  pause)
    for app in "${ALL_APPS[@]}"; do ibmcloud ce app update --name "$app" --min-scale 0 >/dev/null && echo "  $app may now scale to zero"; done
    echo "Apps stop once idle. Note: an app with no instances also stops sending heartbeats. Run 'manage.sh resume' before using MockTrade."
    ;;
  resume)
    for app in "${ALL_APPS[@]}"; do ibmcloud ce app update --name "$app" --min-scale 1 >/dev/null && echo "  $app keeps one instance running"; done
    ;;
  delete)
    for app in "${ALL_APPS[@]}"; do ibmcloud ce app delete --name "$app" --force --ignore-not-found; done
    ;;
  *)
    echo "usage: $0 status | logs <app> | stop <app> | start <app> | pause | resume | delete" >&2
    exit 1
    ;;
esac
