#!/bin/sh
set -eu

if [ "$(uname -s)" != "Darwin" ]; then
  printf '%s\n' 'dot quick ask is supported on macOS only.' >&2
  exit 2
fi

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out=${1:-"${TMPDIR:-/tmp}/orchimera-dot-quick-ask.noindex"}
mkdir -p "$out"
/usr/bin/swiftc -parse-as-library -framework AppKit -framework Carbon "$here/DotQuickAsk.swift" -o "$out/dot-quick-ask"
ORCA_BACKGROUND_LAUNCH=1 "$out/dot-quick-ask" --hidden-probe
