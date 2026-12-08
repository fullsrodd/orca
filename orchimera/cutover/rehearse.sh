#!/usr/bin/env bash
# Rehearses cutover.sh on a separate app: its own name, bundle id, HOME and userData under one
# *.noindex folder. Nothing of the live Orchimera is attached or written:
# - the profile is an APFS clone with pairing, relay identity and absolute paths moved to the test;
# - running agents are emulated by a second v36 daemon (same code as the live one) on a test socket
#   holding the same session ids, because a v36 session follows only its latest attacher;
# - Claude and Codex are stubs (agentCmdOverrides); the keychain is mocked; automations are off.
# Usage: rehearse.sh setup | daemon | start | stop | clean
set -euo pipefail

T=/Users/furutanidaiki/orca/builds.noindex/cutover-test
APP="$T/Orchimera Cutover Test.app"
H=$T/home
UD=$T/ud
OLD_UD="$HOME/Library/Application Support/Claudex Orca"
OLD_PAYLOAD=/Users/furutanidaiki/orca-setup/runtime/current/app.asar.unpacked
LIVE_BIN=/Applications/Orchimera.app/Contents/MacOS/Orca
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/.." && pwd)
CDP_PORT=${CDP_PORT:-9351}
# Session ids the test daemon runs, as running agents in the live daemon would be.
EMULATED=${EMULATED:-}

case "${1:-}" in
setup)
  [ -d "$APP" ] || { echo "missing $APP" >&2; exit 1; }
  rm -rf "$H" "$UD"
  mkdir -p "$H/bin" "$H/Library/Application Support"
  /bin/cp -c -R "$HOME/.claude" "$H/.claude" 2>/dev/null || true
  /bin/cp -c -p "$HOME/.claude.json" "$H/.claude.json"
  cat > "$H/bin/claude" <<EOF
#!/bin/sh
exec /opt/homebrew/bin/node "$REPO/../tests/e2e/fixtures/structured-claude-stub.cjs" "$T/claude-launch.log" "\$@"
EOF
  printf '#!/bin/sh\necho "codex is disabled in the cutover rehearsal" >&2\nexit 1\n' > "$H/bin/codex"
  chmod +x "$H/bin/claude" "$H/bin/codex"
  printf 'export PATH="%s/bin:$PATH"\n' "$H" > "$H/.zshrc"
  /usr/bin/python3 "$HERE/clone-userdata.py" "$OLD_UD" "$UD"
  rm -rf "$UD/daemon"
  /usr/bin/python3 "$HERE/rehearse-sanitize.py" "$UD" "$OLD_UD" "$H"
  echo "rehearsal profile ready: $UD"
  ;;
daemon)
  # A v36 daemon from the live payload, on the test profile's socket, with emulated agents.
  mkdir -p "$UD/daemon"
  NONCE=$(uuidgen | tr 'A-Z' 'a-z')
  ( cd "$H" && nohup env -i HOME="$H" PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL=/bin/zsh LANG=ja_JP.UTF-8 \
      ELECTRON_RUN_AS_NODE=1 "$LIVE_BIN" "$OLD_PAYLOAD/out/main/daemon-entry.js" \
      --socket "$UD/daemon/daemon-v36.sock" --token "$UD/daemon/daemon-v36.token" \
      --pid-record "$UD/daemon/daemon-v36.pid" --launch-nonce "$NONCE" \
      --entry-path "$OLD_PAYLOAD/out/main/daemon-entry.js" --app-version 1.4.215-claudex.20260928 \
      --spawner-exec-path "$LIVE_BIN" --log-file "$T/daemon-v36-test.log" > "$T/daemon-v36-test.out" 2>&1 & )
  for _ in $(seq 1 30); do [ -S "$UD/daemon/daemon-v36.sock" ] && [ -s "$UD/daemon/daemon-v36.token" ] && break; sleep 1; done
  [ -S "$UD/daemon/daemon-v36.sock" ] || { echo "test daemon did not start" >&2; exit 1; }
  for sid in $EMULATED; do
    /opt/homebrew/bin/node "$HERE/rehearse-v36-session.mjs" "$UD/daemon/daemon-v36.sock" "$UD/daemon/daemon-v36.token" "$sid"
  done
  ;;
start)
  ( cd "$H" && nohup env -i HOME="$H" USER="$USER" LOGNAME="$USER" SHELL=/bin/zsh LANG=ja_JP.UTF-8 TMPDIR="$TMPDIR" \
      PATH="$H/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" ORCA_BACKGROUND_LAUNCH=1 \
      ORCHIMERA_HOME="$H/.orchimera" ORCHIMERA_RUN_DIR="$T/run" ORCHIMERA_LEGACY_USER_DATA="$UD" \
      "$APP/Contents/MacOS/Orca" --user-data-dir="$UD" --use-mock-keychain \
      --remote-debugging-port=$CDP_PORT --remote-debugging-address=127.0.0.1 > "$T/app.log" 2>&1 & )
  for _ in $(seq 1 90); do curl -sf "http://127.0.0.1:$CDP_PORT/json/list" > /dev/null && break; sleep 2; done
  curl -sf "http://127.0.0.1:$CDP_PORT/json/list" > /dev/null || { echo "test app did not open CDP" >&2; exit 1; }
  echo "test app up on CDP $CDP_PORT"
  ;;
stop)
  # Only this rehearsal's processes, by exact executable and userData, never by pattern.
  for pid in $(/bin/ps -axo pid=,command= | awk -v a="$APP/Contents/MacOS/Orca --user-data-dir=$UD" 'index($0, a) {print $1}'); do
    kill -TERM "$pid" 2>/dev/null || true
  done
  # The test daemons (v36 emulation and the app's own); each must name this profile's socket.
  for record in "$UD"/daemon/daemon-v*.pid; do
    [ -f "$record" ] || continue
    pid=$(/usr/bin/python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pid"])' "$record" 2>/dev/null || true)
    [ -n "$pid" ] || continue
    if /bin/ps -o command= -p "$pid" | grep -F -- "$UD/daemon/" > /dev/null; then kill -TERM "$pid"; fi
  done
  ;;
clean)
  "$0" stop || true
  sleep 3
  rm -rf "$T"
  ;;
*) echo "usage: $0 setup|daemon|start|stop|clean" >&2; exit 2 ;;
esac
