#!/usr/bin/env bash
# Runs the isolated official Orca CLI with a clean environment (no Orchimera session identity).
R=/Users/furutanidaiki/orca/builds.noindex
H=$R/official-home
exec env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin HOME=$H USER=$USER LANG=ja_JP.UTF-8 ORCA_USER_DATA_PATH=$H/ud "$R/official-orca-1.4.286/Orca.app/Contents/Resources/bin/orca" "$@"
