#!/usr/bin/env bash
# Starts the official Orca in the isolated home, hidden, with a local CDP port for checks.
R=/Users/furutanidaiki/orca/builds.noindex
H=$R/official-home
cd "$H" || exit 1
exec env -u ORCA_CLI_COMMAND -u ORCA_CLI_HANDOFF HOME=$H ORCA_BACKGROUND_LAUNCH=1 \
  "$R/official-orca-1.4.286/Orca.app/Contents/MacOS/Orca" --user-data-dir=$H/ud --remote-debugging-port=${CDP_PORT:-9339} --remote-debugging-address=127.0.0.1
