#!/usr/bin/env bash
# Day-to-day operations for the Code Engine deployment.
#
#   manage.sh status                 apps, URLs and running instances
#   manage.sh wake                   start every app now (e.g. a minute before a demo) and list what registered
#   manage.sh logs s2-stock          recent logs of one app
#   manage.sh stop s5-analytics      demo: remove a service. The app is deleted, its instance gets
#                                    SIGTERM and deregisters from both registries at once.
#   manage.sh start s5-analytics     demo: bring it back from the same image (no rebuild); it registers again
#   manage.sh always-on              keep one instance of every app running (no start-up pauses; uses credits)
#   manage.sh scale-to-zero          back to the default: apps stop when nobody uses MockTrade
#   manage.sh usage                  this month's charges for the account, and Container Registry usage
#   manage.sh cleanup-images         delete old images, keeping the two newest
#   manage.sh delete                 delete every MockTrade app and the build (project and secrets stay)
#   manage.sh delete-everything      delete the whole Code Engine project and the stored images
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
. deploy/codeengine/common.sh
check_cli
ibmcloud ce project select --name "$PROJECT" >/dev/null || fail "project $PROJECT not found; run deploy.sh first."

# Container Registry region of an image such as private.us.icr.io/namespace/repository:tag
cr_region() {
  case "$1" in
    *us.icr.io*) echo us-south ;; *ca.icr.io*) echo ca-tor ;; *uk.icr.io*) echo uk-south ;;
    *de.icr.io*) echo eu-central ;; *jp.icr.io*) echo ap-north ;; *au.icr.io*) echo ap-south ;;
    *br.icr.io*) echo br-sao ;; *jp2.icr.io*) echo jp-osa ;; *fr2.icr.io*) echo eu-fr2 ;; *es.icr.io*) echo eu-es ;;
    *) echo "" ;;
  esac
}

# Sets CR_NAMESPACE for the image the apps run, and points the cr plugin at its region.
use_image_registry() {
  local image region
  read -r image _ <<<"$(saved_image)"
  [ -n "${image:-}" ] || fail "no MockTrade image found."
  region="$(cr_region "$image")"
  [ -n "$region" ] || fail "the image $image is not in IBM Cloud Container Registry."
  ibmcloud cr region-set "$region" >/dev/null
  CR_NAMESPACE="$(printf '%s' "$image" | cut -d/ -f2)"
}

case "${1:-status}" in
  status)
    ibmcloud ce app list
    ;;
  wake)
    url="$(app_url consumer-ui)" || fail "consumer-ui is not deployed."
    echo "Starting every app (10-20 s if they were asleep)..."
    curl -fsS --max-time 90 "$url/api/wake" | node -e '
      const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
      if (!r.enabled) { console.log("Wake mode is off for this web app."); process.exit(0); }
      for (const c of r.components) console.log(`  ${c.ok ? "up  " : "DOWN"}  ${c.name ?? c.url}  ${c.ms} ms${c.error ? ` (${c.error})` : ""}`);
      console.log(r.notYetRegistered.length ? `Not registered yet: ${r.notYetRegistered.join(", ")}` : "All started services are registered.");'
    echo "Web app: $url"
    ;;
  logs)
    ibmcloud ce app logs --name "${2:?usage: manage.sh logs <app>}" --tail 100
    ;;
  stop)
    app="${2:?usage: manage.sh stop <app>}"
    ibmcloud ce app delete --name "$app" --force --wait
    echo "Stopped $app. It deregistered on shutdown; bring it back with: manage.sh start $app"
    ;;
  start)
    app="${2:?usage: manage.sh start <app>}"
    if app_exists "$app"; then
      echo "$app is already deployed"
      exit 0
    fi
    read -r image secret <<<"$(saved_image)"
    [ -n "${image:-}" ] || fail "no saved image; redeploy with deploy/codeengine/deploy.sh $app"
    flags_for "$app"
    say "Starting $app from $image"
    ibmcloud ce app create --name "$app" --image "$image" ${secret:+--registry-secret "$secret"} "${RUN_FLAGS[@]}" ${CREATE_FLAGS[@]+"${CREATE_FLAGS[@]}"}
    ;;
  always-on)
    echo "Every app will keep one instance running. The eight apps use the monthly free tier in about"
    echo "28 hours, and about US\$3.60 per day after that. Switch back with: manage.sh scale-to-zero"
    for app in "${ALL_APPS[@]}"; do ibmcloud ce app update --name "$app" --min-scale 1 >/dev/null && echo "  $app: always on"; done
    ;;
  scale-to-zero)
    for app in "${ALL_APPS[@]}"; do ibmcloud ce app update --name "$app" --min-scale 0 >/dev/null && echo "  $app: stops when idle"; done
    ;;
  usage)
    say "Charges this month (all services; the free tier is subtracted before anything is billed)"
    ibmcloud billing account-usage -d "$(date -u +%Y-%m)" || echo "(needs the account owner or a billing administrator)"
    say "Container Registry"
    ibmcloud cr quota || true
    ;;
  cleanup-images)
    use_image_registry
    ibmcloud cr retention-run --images 2 --force "$CR_NAMESPACE"
    ;;
  delete)
    for app in "${ALL_APPS[@]}"; do ibmcloud ce app delete --name "$app" --force --ignore-not-found; done
    ibmcloud ce build delete --name "$BUILD_NAME" --force --ignore-not-found || true
    echo "Apps deleted. The project, secrets and stored images remain (manage.sh delete-everything removes them)."
    ;;
  delete-everything)
    image_ns=""
    if read -r image _ <<<"$(saved_image)" && [ -n "${image:-}" ] && [ -n "$(cr_region "$image")" ]; then
      ibmcloud cr region-set "$(cr_region "$image")" >/dev/null
      image_ns="$(printf '%s' "$image" | cut -d/ -f2)"
    fi
    ibmcloud ce project delete --name "$PROJECT" --hard --force
    if [ -n "$image_ns" ]; then ibmcloud cr namespace-rm "$image_ns" --force || true; fi
    rm -f "$STATE_DIR/image"
    echo "Deleted the Code Engine project $PROJECT${image_ns:+ and the image namespace $image_ns}."
    ;;
  *)
    echo "usage: $0 status | wake | logs <app> | stop <app> | start <app> | always-on | scale-to-zero | usage | cleanup-images | delete | delete-everything" >&2
    exit 1
    ;;
esac
