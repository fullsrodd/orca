#!/usr/bin/env bash
# Restores the legacy Orchimera from every durable state cutover.sh can leave behind.
# Usage: rollback.sh <backup dir> --user-said "<the owner's exact words>"
# Dry-run: rollback.sh <backup dir> --dry-run
set -euo pipefail

BACKUP=${1:?backup dir}
DRY=0
USER_SAID=''
shift
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    --user-said) USER_SAID=${2:?words after --user-said}; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [ "$DRY" != 1 ] && [ -z "$USER_SAID" ]; then
  echo 'Refusing rollback: pass --user-said with the owner’s exact words asking to return to the old Orchimera.' >&2
  exit 2
fi

HERE=$(cd "$(dirname "$0")" && pwd)
BUILDS=${ORCHIMERA_CUTOVER_BUILDS:-/Users/furutanidaiki/orca/builds.noindex}
APP=${ORCHIMERA_CUTOVER_APP:-/Applications/Orchimera.app}
NEW_UD=${ORCHIMERA_CUTOVER_NEW_UD:-$HOME/Library/Application Support/orca}
CHROME_HOSTS=${ORCHIMERA_CUTOVER_CHROME_HOSTS:-$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts}
LEGACY="$BACKUP/legacy-Orchimera.app"
OLD_LEGACY="$BACKUP/Orchimera.app"
CANDIDATE="$BACKUP/candidate-Orca.app"
OFFICIAL="$BACKUP/official-Orca.app"

run() {
  echo "+ $*"
  [ "$DRY" = 1 ] || "$@"
}

bundle_id() {
  [ -f "$1/Contents/Info.plist" ] || return 0
  /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist" 2>/dev/null || true
}

is_legacy() { [ "$(bundle_id "$1")" = jp.walkers.claudex-orca ]; }
is_official() { [ "$(bundle_id "$1")" = com.stablyai.orca ]; }

[ "$DRY" = 1 ] || touch "$HOME/.orchimera-keepalive-off"
official_running() { /bin/ps -axo command= | grep -F -x "$APP/Contents/MacOS/Orca" > /dev/null && is_official "$APP"; }
if official_running; then
  if [ "$DRY" = 1 ]; then
    echo "+ quit the official app (AppleScript quit)"
  else
    /usr/bin/osascript -e 'tell application id "com.stablyai.orca" to quit' || true
    for _ in $(seq 1 60); do official_running || break; sleep 1; done
    sleep 3
  fi
fi
if [ "$DRY" != 1 ] && official_running; then
  echo "The official app is still running at $APP. Quit it first." >&2
  exit 1
fi

if [ ! -d "$LEGACY" ] && [ -d "$OLD_LEGACY" ]; then
  LEGACY=$OLD_LEGACY
fi

if is_official "$APP" && is_legacy "$LEGACY"; then
  run /usr/bin/python3 "$HERE/atomic-app-swap.py" "$APP" "$LEGACY"
  run mv "$LEGACY" "$OFFICIAL"
elif is_legacy "$APP"; then
  if is_official "$CANDIDATE" && [ ! -e "$OFFICIAL" ]; then
    run mv "$CANDIDATE" "$OFFICIAL"
  elif is_official "$LEGACY" && [ ! -e "$OFFICIAL" ]; then
    run mv "$LEGACY" "$OFFICIAL"
  fi
elif [ ! -e "$APP" ] && is_legacy "$LEGACY"; then
  run mkdir -p "$(dirname "$APP")"
  run mv "$LEGACY" "$APP"
else
  echo "Cannot identify a safe app restore state (installed=$(bundle_id "$APP"), backup=$(bundle_id "$LEGACY"))." >&2
  exit 1
fi

[ "$DRY" = 1 ] || { mkdir -p "$HOME/.orchimera"; echo observe > "$HOME/.orchimera/taskgod-mode"; }
if [ "${ORCHIMERA_CUTOVER_SKIP_KEEPALIVE:-0}" != 1 ]; then
  run /usr/bin/python3 "$HERE/update-keepalive.py" --restore-orchimera
fi

if [ -e "$NEW_UD" ] && [ ! -e "$BACKUP/orca-userdata-after" ]; then
  run mv "$NEW_UD" "$BACKUP/orca-userdata-after"
fi
if [ -d "$BACKUP/orca-userdata-before" ] && [ ! -e "$NEW_UD" ]; then
  run mv "$BACKUP/orca-userdata-before" "$NEW_UD"
fi

restore() {
  local saved="$BACKUP/$(echo "$1" | sed "s#^$HOME/##; s#/#__#g")"
  [ -e "$saved" ] && run cp -p "$saved" "$1"
  return 0
}
if [ "${ORCHIMERA_CUTOVER_SKIP_CONFIG_RESTORE:-0}" != 1 ]; then
  run /usr/bin/python3 "$HERE/rewrite-agent-configs.py" --app "$APP" --restore-orchimera
  restore "$CHROME_HOSTS/jp.walkers.orchimera.chrome_relay.json"
  if [ -d "$BACKUP/orca-agent-hooks" ]; then
    run rsync -a "$BACKUP/orca-agent-hooks/" "$HOME/.orca/agent-hooks/"
  fi
fi

run rm -f "$HOME/.orchimera-keepalive-off" "$BUILDS/cutover-current"
[ "$DRY" = 1 ] || printf 'rolled-back\n' > "$BACKUP/cutover-state"
if [ "${ORCHIMERA_CUTOVER_SKIP_OPEN:-0}" != 1 ]; then
  run /usr/bin/open -g "$APP"
fi
echo "rolled back to Orchimera."
