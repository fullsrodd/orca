#!/bin/sh
# Cutover only: points Chrome's Orchimera extension at this plugin's relay.
# Usage: install-native-host.sh <Orca.app path> [<NativeMessagingHosts dir>]
# Rewrites ~/.orchimera/chrome-relay/orchimera-chrome-host and
# <dir>/jp.walkers.orchimera.chrome_relay.json (default: Chrome's user-level folder).
# The caller keeps the old JSON for rollback. Chrome picks the change up on its next connect
# (the extension retries every minute), no restart needed.
set -eu
APP="${1:?usage: install-native-host.sh <Orca.app path> [hosts dir]}"
BIN="$APP/Contents/MacOS/Orca"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
[ -x "$BIN" ] || { echo "not an Orca app: $APP" >&2; exit 2; }
if [ $# -ge 2 ]; then
  ELECTRON_RUN_AS_NODE=1 "$BIN" "$HERE/worker/chrome/install.mjs" --node "$BIN" --register --hosts-dir "$2"
else
  ELECTRON_RUN_AS_NODE=1 "$BIN" "$HERE/worker/chrome/install.mjs" --node "$BIN" --register
fi
