#!/usr/bin/env bash
# Rehearses the complete post-start cutover on a separate app, HOME, userData, TaskGod server,
# plugin copies and Chrome native-host directory under one *.noindex folder.
# Usage: rehearse.sh setup | daemon | start | proof | run | stop | clean
set -euo pipefail

T=${ORCHIMERA_REHEARSAL_ROOT:-/Users/furutanidaiki/orca/builds.noindex/cutover-test}
APP="$T/Orchimera Cutover Test.app"
H=$T/home
UD=$T/ud
SOURCE_ROOT=${ORCHIMERA_REHEARSAL_SOURCE_ROOT:-/Users/furutanidaiki/orca/builds.noindex/cutover-backup-20261209-162209}
SOURCE_APP=${ORCHIMERA_REHEARSAL_SOURCE_APP:-$SOURCE_ROOT/official-Orca.app}
SOURCE_UD=${ORCHIMERA_REHEARSAL_SOURCE_UD:-$SOURCE_ROOT/orca-userdata-after}
SOURCE_TOKEN=${ORCHIMERA_REHEARSAL_TASKGOD_TOKEN:-$SOURCE_UD/taskgod-ledger.token}
DAEMON_ENTRY="$APP/Contents/Resources/app.asar.unpacked/out/main/daemon-entry.js"
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/.." && pwd)
PLUGINS=$T/plugins
CDP_PORT=${CDP_PORT:-9351}
TASKGOD_PORT=${TASKGOD_PORT:-19352}
EMULATED=${EMULATED:-}

load_plugin() {
  local plugin=$1 output fingerprint
  output=$(env -u ORCA_CLI_COMMAND HOME="$H" ORCA_USER_DATA_PATH="$UD" "$APP/Contents/Resources/bin/orca" \
    plugin dev load "$PLUGINS/$plugin" 2>&1 || true)
  fingerprint=$(printf '%s\n' "$output" | sed -n 's/^Fingerprint: //p' | head -1)
  if [ -n "$fingerprint" ]; then
    env -u ORCA_CLI_COMMAND HOME="$H" ORCA_USER_DATA_PATH="$UD" "$APP/Contents/Resources/bin/orca" \
      plugin dev load "$PLUGINS/$plugin" --approve "$fingerprint"
  elif ! printf '%s\n' "$output" | grep -qE 'running|Reloaded|already approved'; then
    printf '%s\n' "$output" >&2
    return 1
  fi
}

case "${1:-}" in
setup)
  [ -d "$SOURCE_APP" ] || { echo "missing candidate $SOURCE_APP" >&2; exit 1; }
  [ -d "$SOURCE_UD" ] || { echo "missing source userData $SOURCE_UD" >&2; exit 1; }
  [ -f "$SOURCE_TOKEN" ] || { echo "missing isolated TaskGod token source $SOURCE_TOKEN" >&2; exit 1; }
  rm -rf "$T"
  mkdir -p "$H/bin" "$H/Library/Application Support" "$PLUGINS" "$T/components"
  /bin/cp -c -R -p "$SOURCE_APP" "$APP"
  # Electron resolves its nested helper names from CFBundleName; keep "Orca" and change only the
  # user-visible name and bundle identifier.
  /usr/libexec/PlistBuddy -c 'Set :CFBundleDisplayName Orchimera Cutover Test' "$APP/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier local.orchimera.cutover-test' "$APP/Contents/Info.plist"
  /usr/bin/codesign --force --deep --sign - "$APP"
  /usr/bin/codesign --verify --deep --strict "$APP"
  /bin/cp -c -R "$REPO/plugins/." "$PLUGINS/"
  /bin/cp -c -R "$REPO/components/dot-bots-bridge" "$T/components/"
  env ELECTRON_RUN_AS_NODE=1 "$APP/Contents/MacOS/Orca" "$REPO/scripts/render-manifests.mjs" \
    "$APP" --plugins-dir "$PLUGINS"
  cat > "$H/bin/claude" <<EOF
#!/bin/sh
exec /opt/homebrew/bin/node "$REPO/../tests/e2e/fixtures/structured-claude-stub.cjs" "$T/claude-launch.log" "\$@"
EOF
  printf '#!/bin/sh\necho "codex is disabled in the cutover rehearsal" >&2\nexit 1\n' > "$H/bin/codex"
  chmod +x "$H/bin/claude" "$H/bin/codex"
  printf '{}\n' > "$H/.claude.json"
  printf 'export PATH="%s/bin:$PATH"\n' "$H" > "$H/.zshrc"
  /usr/bin/python3 "$HERE/clone-userdata.py" "$SOURCE_UD" "$UD"
  rm -rf "$UD/daemon"
  REHEARSAL_SOURCE_CLAUDE="/Users/furutanidaiki/.claude" /usr/bin/python3 "$HERE/rehearse-sanitize.py" \
    "$UD" "$SOURCE_UD" "$H" "http://127.0.0.1:$TASKGOD_PORT" "$SOURCE_TOKEN"
  mkdir -p "$H/.orchimera" "$T/dot-memory"
  printf 'off\n' > "$H/.orchimera/taskgod-mode"
  for file in USER.md NOTICES.md TOOLS.md; do printf '# rehearsal\n' > "$T/dot-memory/$file"; done
  echo "rehearsal profile ready: $UD"
  ;;
daemon)
  mkdir -p "$UD/daemon"
  NONCE=$(uuidgen | tr 'A-Z' 'a-z')
  ( cd "$H" && nohup env -i HOME="$H" PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL=/bin/zsh LANG=ja_JP.UTF-8 \
      ELECTRON_RUN_AS_NODE=1 "$APP/Contents/MacOS/Orca" "$DAEMON_ENTRY" \
      --socket "$UD/daemon/daemon-v36.sock" --token "$UD/daemon/daemon-v36.token" \
      --pid-record "$UD/daemon/daemon-v36.pid" --launch-nonce "$NONCE" \
      --entry-path "$DAEMON_ENTRY" --app-version 1.4.287 \
      --spawner-exec-path "$APP/Contents/MacOS/Orca" --log-file "$T/daemon-v36-test.log" > "$T/daemon-v36-test.out" 2>&1 & )
  for _ in $(seq 1 30); do [ -S "$UD/daemon/daemon-v36.sock" ] && [ -s "$UD/daemon/daemon-v36.token" ] && break; sleep 1; done
  [ -S "$UD/daemon/daemon-v36.sock" ] || { echo "test daemon did not start" >&2; exit 1; }
  for sid in $EMULATED; do
    /opt/homebrew/bin/node "$HERE/rehearse-v36-session.mjs" "$UD/daemon/daemon-v36.sock" "$UD/daemon/daemon-v36.token" "$sid"
  done
  ;;
start)
  rm -f "$T/taskgod-server.ready" "$T/taskgod-requests.jsonl" "$T/offline-sandbox.checked" "$T/taskgod-plugin-logs.json"
  nohup /opt/homebrew/bin/node "$HERE/rehearse-taskgod-server.mjs" "$T" "$TASKGOD_PORT" > "$T/taskgod-server.log" 2>&1 &
  for _ in $(seq 1 30); do [ -s "$T/taskgod-server.ready" ] && break; sleep 1; done
  [ -s "$T/taskgod-server.ready" ] || { echo "local TaskGod rehearsal server did not start" >&2; exit 1; }
  /usr/bin/sandbox-exec -f "$HERE/rehearse-offline.sb" /usr/bin/curl -sf "http://127.0.0.1:$TASKGOD_PORT/api/tasks" > /dev/null
  if /usr/bin/sandbox-exec -f "$HERE/rehearse-offline.sb" /usr/bin/curl -sf --max-time 3 https://example.com > /dev/null 2>&1; then
    echo "offline sandbox allowed an external request" >&2
    exit 1
  fi
  printf 'localhost only\n' > "$T/offline-sandbox.checked"
  ( cd "$H" && nohup env -i HOME="$H" USER="$USER" LOGNAME="$USER" SHELL=/bin/zsh LANG=ja_JP.UTF-8 TMPDIR="$TMPDIR" \
      PATH="$H/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" ORCA_BACKGROUND_LAUNCH=1 \
      ORCHIMERA_HOME="$H" ORCHIMERA_RUN_DIR="$T/run" ORCHIMERA_LEGACY_USER_DATA="$UD" \
      /usr/bin/sandbox-exec -f "$HERE/rehearse-offline.sb" "$APP/Contents/MacOS/Orca" --no-sandbox --user-data-dir="$UD" --use-mock-keychain \
      --remote-debugging-port=$CDP_PORT --remote-debugging-address=127.0.0.1 > "$T/app.log" 2>&1 & )
  for _ in $(seq 1 90); do curl -sf "http://127.0.0.1:$CDP_PORT/json/list" > /dev/null && break; sleep 2; done
  curl -sf "http://127.0.0.1:$CDP_PORT/json/list" > /dev/null || { echo "test app did not open CDP" >&2; exit 1; }
  for plugin in orchimera-browser orchimera-taskgod orchimera-agent-care orchimera-sources \
    orchimera-dot-planning orchimera-workflow orchimera-hub orchimera-claudex-archive; do
    load_plugin "$plugin"
  done
  env HOME="$H" ORCA_USER_DATA_PATH="$UD" node "$REPO/scripts/migrate-dot-to-bot.mjs" "$UD" "$T/dot-memory" "$CDP_PORT"
  for employee in codex-app orchimera-app; do
    mkdir -p "$T/employees/$employee"
    printf '{"name":"rehearsal-%s","role":"fixture","mission":"cutover rehearsal","defaultProvider":"codex"}\n' "$employee" \
      > "$T/employees/$employee/.orchimera-agent.json"
  done
  env HOME="$H" ORCA_USER_DATA_PATH="$UD" node "$REPO/scripts/migrate-employees-to-bots.mjs" "$UD" "$CDP_PORT" \
    "$T/employees/codex-app" "$T/employees/orchimera-app"
  env -u ORCA_CLI_COMMAND HOME="$H" ORCA_USER_DATA_PATH="$UD" node "$REPO/scripts/setup-dot-bot.mjs" \
    --apply --orca "$APP/Contents/Resources/bin/orca" --app "$APP"
  env HOME="$H" ORCHIMERA_HOME="$H" ORCHIMERA_RUN_DIR="$T/run" \
    "$PLUGINS/orchimera-browser/chrome/install-native-host.sh" "$APP" "$T/chrome-hosts"
  for plugin in orchimera-browser orchimera-taskgod orchimera-agent-care orchimera-sources \
    orchimera-dot-planning orchimera-workflow orchimera-hub orchimera-claudex-archive; do
    load_plugin "$plugin"
  done
  echo "test app up on CDP $CDP_PORT with 8 plugins, Bots/dot and isolated Chrome host"
  ;;
proof)
  env -u ORCA_CLI_COMMAND HOME="$H" ORCA_USER_DATA_PATH="$UD" "$APP/Contents/Resources/bin/orca" \
    plugin logs local.orchimera-taskgod --json > "$T/taskgod-plugin-logs.json"
  /usr/bin/python3 "$HERE/rehearse-taskgod-proof.py" "$T" "$UD"
  /usr/bin/python3 "$HERE/rehearse-proof.py" "$T" "$UD" "$APP" "$CDP_PORT"
  ;;
run)
  "$0" daemon
  "$0" start
  "$0" proof
  ;;
stop)
  for pid in $(/bin/ps -axo pid=); do
    command=$(/bin/ps -o command= -p "$pid")
    case "$command" in
      "$APP/Contents/"*|*"$T/claude-launch.log"*) kill -TERM "$pid" 2>/dev/null || true ;;
    esac
  done
  for record in "$UD"/daemon/daemon-v*.pid; do
    [ -f "$record" ] || continue
    pid=$(/usr/bin/python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pid"])' "$record" 2>/dev/null || true)
    [ -n "$pid" ] || continue
    if /bin/ps -o command= -p "$pid" | grep -F -- "$UD/daemon/" > /dev/null; then kill -TERM "$pid"; fi
  done
  if [ -s "$T/taskgod-server.pid" ]; then
    pid=$(cat "$T/taskgod-server.pid")
    command=$(/bin/ps -o command= -p "$pid" 2>/dev/null || true)
    case "$command" in
      *"$HERE/rehearse-taskgod-server.mjs $T $TASKGOD_PORT"*) kill -TERM "$pid" 2>/dev/null || true ;;
    esac
  fi
  ;;
clean)
  "$0" stop || true
  sleep 3
  rm -rf "$T"
  ;;
*) echo "usage: $0 setup|daemon|start|proof|run|stop|clean" >&2; exit 2 ;;
esac
