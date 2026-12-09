#!/usr/bin/env bash
# Switches this Mac from Orchimera to the official Orca + orchimera-* plugins + Bots.
# Everything it replaces is kept under $BACKUP; rollback.sh undoes it.
# Usage: cutover.sh [--dry-run] [--quit-orchimera]
#   --quit-orchimera: quit a running Orchimera through its deploy-quit RPC (plain quit as fallback).
#   Its terminal daemon keeps running and the official app attaches to it (clone-userdata.py).
set -euo pipefail

DRY=0
QUIT=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --quit-orchimera) QUIT=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done
# This branch's orchimera/ (cutover, plugins, scripts), wherever it is checked out.
REPO=$(cd "$(dirname "$0")/.." && pwd)
BUILDS=${ORCHIMERA_CUTOVER_BUILDS:-/Users/furutanidaiki/orca/builds.noindex}
# The candidate package (official Orca + the host extensions this branch adds), built with
# `pnpm run build:unpack` and copied here; CANDIDATE_APP points elsewhere for a dry run.
OFFICIAL_SRC=${CANDIDATE_APP:-$BUILDS/orchimera-candidate/Orca.app}
APP=${ORCHIMERA_CUTOVER_APP:-/Applications/Orchimera.app}
OLD_UD=${ORCHIMERA_CUTOVER_OLD_UD:-$HOME/Library/Application Support/Claudex Orca}
NEW_UD=${ORCHIMERA_CUTOVER_NEW_UD:-$HOME/Library/Application Support/orca}
CHROME_HOSTS=${ORCHIMERA_CUTOVER_CHROME_HOSTS:-$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts}
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP=$BUILDS/cutover-backup-$STAMP
CDP_PORT=9341

run() {
  echo "+ $*"
  [ "$DRY" = 1 ] || "$@"
}

mark() {
  [ "$DRY" = 1 ] || { printf '%s\n' "$1" > "$BACKUP/cutover-state.tmp"; mv "$BACKUP/cutover-state.tmp" "$BACKUP/cutover-state"; }
}

orchimera_running() { /bin/ps -axo command= | grep -x "$APP/Contents/MacOS/Orca" > /dev/null; }

# --- 0. Preconditions -------------------------------------------------------------------------
if orchimera_running && [ "$QUIT" != 1 ]; then
  echo "Orchimera is still running. Quit it first, or pass --quit-orchimera (its sessions keep running in its terminal daemon)." >&2
  exit 1
fi
if /bin/ps -axo command= | grep "official-orca-1.4.28[6]/Orca.app/Contents/MacOS/Orca --user-data-dir" > /dev/null; then
  echo "An isolated official Orca test instance is running; stop it first (it shares ~/.orchimera)." >&2
  exit 1
fi
[ -d "$OFFICIAL_SRC" ] || { echo "missing $OFFICIAL_SRC" >&2; exit 1; }
[ -f "$APP/Contents/Info.plist" ] || { echo "missing $APP" >&2; exit 1; }
if /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist" | grep -q '^com.stablyai.orca$' &&
  [ -f "$BUILDS/cutover-current" ]; then
  echo "Already cut over ($(cat "$BUILDS/cutover-current"))." >&2
  exit 1
fi

echo "backup: $BACKUP"
run mkdir -p "$BACKUP"
[ "$DRY" = 1 ] || echo "$BACKUP" > "$BUILDS/cutover-current"
mark prepared

# --- 1. Pause Orchimera's keepalive (it would reopen the app mid-switch) -----------------------
run touch "$HOME/.orchimera-keepalive-off"
run /usr/bin/python3 "$REPO/cutover/update-keepalive.py"

# --- 1b. Quit Orchimera the way deploys do (no running-work prompt); its daemon stays up --------
if [ "$DRY" != 1 ] && [ -x "$HOME/.agent-gui-guard.sh" ] && ! "$HOME/.agent-gui-guard.sh" --wait; then
  /usr/bin/python3 "$REPO/cutover/update-keepalive.py" --restore-orchimera
  rm -f "$HOME/.orchimera-keepalive-off" "$BUILDS/cutover-current"
  echo "The owner is using the Mac; nothing switched." >&2
  exit 1
fi
if orchimera_running; then
  if [ "$DRY" = 1 ]; then
    echo "+ quit Orchimera (app.quitForDeploy, then AppleScript quit)"
  else
    if /usr/bin/python3 -I "$HOME/orca-setup/request-deploy-quit.py"; then
      for _ in $(seq 1 90); do orchimera_running || break; sleep 1; done
    fi
    if orchimera_running; then
      /usr/bin/osascript -e 'tell application id "jp.walkers.claudex-orca" to quit' || true
      for _ in $(seq 1 60); do orchimera_running || break; sleep 1; done
    fi
    sleep 3
    if orchimera_running; then
      echo "Orchimera did not quit; nothing switched." >&2
      /usr/bin/python3 "$REPO/cutover/update-keepalive.py" --restore-orchimera
      rm -f "$HOME/.orchimera-keepalive-off" "$BUILDS/cutover-current"
      exit 1
    fi
  fi
fi

# --- 2. Back up every file the official app or this script rewrites ---------------------------
for file in "$HOME/.claude.json" "$HOME/.claude/settings.json" "$HOME/.codex/config.toml" "$HOME/.codex/hooks.json" \
  "$HOME/.claude/CLAUDE.md" "$HOME/.codex/AGENTS.md" "$CHROME_HOSTS/jp.walkers.orchimera.chrome_relay.json"; do
  [ -e "$file" ] && run cp -p "$file" "$BACKUP/$(echo "$file" | sed "s#^$HOME/##; s#/#__#g")"
done
[ -d "$HOME/.orca/agent-hooks" ] && run cp -Rp "$HOME/.orca/agent-hooks" "$BACKUP/orca-agent-hooks"

# --- 3. The app: stage a complete bundle, then exchange it atomically -------------------------
# Chrome can invoke the registered native host at any instant. Copying directly into $APP exposed
# a half-written bundle and caused a dyld crash before Electron Framework had arrived.
STAGED_APP="$BACKUP/candidate-Orca.app"
run /bin/cp -c -R -p "$OFFICIAL_SRC" "$STAGED_APP"
if [ "$DRY" != 1 ]; then
  /usr/bin/codesign --verify --deep --strict "$STAGED_APP"
fi
run /usr/bin/python3 "$REPO/cutover/atomic-app-swap.py" "$APP" "$STAGED_APP"
run mv "$STAGED_APP" "$BACKUP/legacy-Orchimera.app"
mark app-swapped

# --- 4. Data: the official app's profile starts as an APFS clone of Orchimera's ---------------
[ -e "$NEW_UD" ] && run mv "$NEW_UD" "$BACKUP/orca-userdata-before"
run /usr/bin/python3 "$REPO/cutover/clone-userdata.py" "$OLD_UD" "$NEW_UD"
run /usr/bin/python3 "$REPO/cutover/quarantine-cross-signature-secrets.py" \
  "$NEW_UD" "$BACKUP/cross-signature-secrets"
mark userdata-cloned

# --- 5. Agent configs: browser, ledger and source analysis now come from the plugins ----------
run env ELECTRON_RUN_AS_NODE=1 "$APP/Contents/MacOS/Orca" "$REPO/scripts/render-manifests.mjs" "$APP"
run /usr/bin/python3 "$REPO/cutover/rewrite-agent-configs.py" --app "$APP" --plugins "$REPO/plugins"
mark configs-rewritten

# --- 6. TaskGod runs move to the plugin --------------------------------------------------------
run mkdir -p "$HOME/.orchimera"
[ "$DRY" = 1 ] || echo active > "$HOME/.orchimera/taskgod-mode"

# --- 7. Start the official app (visible: this is the switch) with a local CDP port -------------
if [ "$DRY" = 1 ]; then
  echo "+ start $APP with --remote-debugging-port=$CDP_PORT"
else
  ( cd "$HOME" && nohup "$APP/Contents/MacOS/Orca" --remote-debugging-port=$CDP_PORT --remote-debugging-address=127.0.0.1 \
      > "$BACKUP/first-start.log" 2>&1 & )
  ready=0
  for _ in $(seq 1 90); do
    if [ -f "$NEW_UD/orca-runtime.json" ] && curl -sf "http://127.0.0.1:$CDP_PORT/json/list" > /dev/null; then
      ready=1
      break
    fi
    sleep 2
  done
  [ "$ready" = 1 ] || { echo "Official Orca did not become ready; use rollback.sh $BACKUP" >&2; exit 1; }
fi
mark app-started

# --- 8. Plugins ------------------------------------------------------------------------------
CLI="$APP/Contents/Resources/bin/orca"
for plugin in orchimera-browser orchimera-taskgod orchimera-agent-care orchimera-sources orchimera-dot-planning orchimera-workflow \
  orchimera-hub orchimera-claudex-archive; do
  if [ "$DRY" = 1 ]; then
    echo "+ $CLI plugin dev load $REPO/plugins/$plugin --approve <fingerprint>"
    continue
  fi
  output=$(env -u ORCA_CLI_COMMAND ORCA_USER_DATA_PATH="$NEW_UD" "$CLI" plugin dev load "$REPO/plugins/$plugin" 2>&1 || true)
  fingerprint=$(printf '%s\n' "$output" | sed -n 's/^Fingerprint: //p' | head -1)
  if [ -n "$fingerprint" ]; then
    env -u ORCA_CLI_COMMAND ORCA_USER_DATA_PATH="$NEW_UD" "$CLI" plugin dev load "$REPO/plugins/$plugin" --approve "$fingerprint"
  elif ! printf '%s\n' "$output" | grep -qE 'running|Reloaded|already approved'; then
    printf '%s\n' "$output" >&2
    exit 1
  fi
done
mark plugins-loaded

# --- 9. Bots: dot (fresh memory from the home server) and the AI employees ---------------------
MEM=$BACKUP/dot-memory
if [ "$DRY" = 1 ]; then
  echo "+ fetch dot memory; migrate Bots; setup dot planning MCP and automations"
else
  mkdir -p "$MEM"
  ssh -o BatchMode=yes -o ConnectTimeout=10 home-win \
    'wsl.exe --exec bash -lc "cd ~/.config/orca/dot-home && tar czf - USER.md NOTICES.md TOOLS.md memory people projects"' \
    2>/dev/null | tar xzf - -C "$MEM" || cp -R "$BUILDS/migration/dot-memory/." "$MEM/" ||
    echo "! dot memory not fetched from home-win; dot keeps the memory cloned with the profile" >&2
  node "$REPO/scripts/migrate-dot-to-bot.mjs" "$NEW_UD" "$MEM" "$CDP_PORT"
  node "$REPO/scripts/migrate-employees-to-bots.mjs" "$NEW_UD" "$CDP_PORT" \
    /Users/furutanidaiki/claudex/agents/ai-employee-codex-app /Users/furutanidaiki/claudex/agents/ai-employee-orchimera-app
  env -u ORCA_CLI_COMMAND ORCA_USER_DATA_PATH="$NEW_UD" node "$REPO/scripts/setup-dot-bot.mjs" \
    --apply --orca "$CLI" --app "$APP"
fi
mark bots-migrated

# --- 10. Chrome: the extension's native host now reaches the plugin ----------------------------
if [ -x "$REPO/plugins/orchimera-browser/chrome/install-native-host.sh" ]; then
  run "$REPO/plugins/orchimera-browser/chrome/install-native-host.sh" "$APP"
else
  echo "! Chrome relay host not switched (plugin has no install-native-host.sh yet)"
fi
mark chrome-switched

run rm -f "$HOME/.orchimera-keepalive-off"
mark complete
echo "cut over. Backup and rollback: $REPO/cutover/rollback.sh $BACKUP"
