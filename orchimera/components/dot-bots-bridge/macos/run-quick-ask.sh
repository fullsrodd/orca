#!/bin/sh
set -eu

if [ "$(uname -s)" != "Darwin" ]; then
  printf '%s\n' 'dot quick ask is supported on macOS only.' >&2
  exit 2
fi

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
scratch="${TMPDIR:-/tmp}/orchimera-dot-quick-ask-$$.noindex"
cleanup() { rm -rf "$scratch"; }
trap cleanup EXIT HUP INT TERM
mkdir -p "$scratch"
/usr/bin/swiftc -parse-as-library -framework AppKit -framework Carbon "$here/DotQuickAsk.swift" -o "$scratch/dot-quick-ask"
"$scratch/dot-quick-ask" "$@"
