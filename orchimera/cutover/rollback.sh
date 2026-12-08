#!/usr/bin/env bash
# Undoes cutover.sh: Orchimera back at /Applications/Orchimera.app with its own configs.
# The official app's profile is kept aside (not deleted) in the backup folder.
# Usage: rollback.sh <backup dir printed by cutover.sh> --user-said "<the owner's exact words>"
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
BUILDS=/Users/furutanidaiki/orca/builds.noindex
APP=/Applications/Orchimera.app
NEW_UD="$HOME/Library/Application Support/orca"
CHROME_HOSTS="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"

run() {
  echo "+ $*"
  [ "$DRY" = 1 ] || "$@"
}

[ -d "$BACKUP/Orchimera.app" ] || { echo "no Orchimera.app in $BACKUP" >&2; exit 1; }
# Keep the keepalive from reopening either app while the bundles move.
[ "$DRY" = 1 ] || touch "$HOME/.orchimera-keepalive-off"
official_running() { /bin/ps -axo command= | grep "^$APP/Contents/MacOS/Orca\( --remote-debugging\|$\)" > /dev/null; }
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

# Only one app may run TaskGod work.
[ "$DRY" = 1 ] || echo observe > "$HOME/.orchimera/taskgod-mode"
run /usr/bin/python3 "$(dirname "$0")/update-keepalive.py" --restore-orchimera

run mv "$APP" "$BACKUP/official-Orca.app"
run mv "$BACKUP/Orchimera.app" "$APP"

[ -e "$NEW_UD" ] && run mv "$NEW_UD" "$BACKUP/orca-userdata-after"
[ -d "$BACKUP/orca-userdata-before" ] && run mv "$BACKUP/orca-userdata-before" "$NEW_UD"

restore() {
  local saved="$BACKUP/$(echo "$1" | sed "s#^$HOME/##; s#/#__#g")"
  [ -e "$saved" ] && run cp -p "$saved" "$1"
  return 0
}
# Only the entries cutover changed; Claude/Codex keep everything else written since.
run /usr/bin/python3 "$(dirname "$0")/rewrite-agent-configs.py" --app "$APP" --restore-orchimera
restore "$CHROME_HOSTS/jp.walkers.orchimera.chrome_relay.json"
# Orchimera rewrites its agent hooks (settings.json, hooks.json) when it starts.
if [ -d "$BACKUP/orca-agent-hooks" ]; then
  run rsync -a "$BACKUP/orca-agent-hooks/" "$HOME/.orca/agent-hooks/"
fi

run rm -f "$HOME/.orchimera-keepalive-off" "$BUILDS/cutover-current"
run /usr/bin/open -g "$APP"
echo "rolled back to Orchimera."
