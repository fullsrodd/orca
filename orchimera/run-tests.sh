#!/bin/bash
# Runs every Orchimera plugin test file with a per-file time limit (two MCP server tests wait on stdin otherwise).
cd "$(dirname "$0")"
# Short base: the worker tests listen on Unix sockets (104-byte limit on macOS).
export TEST_TMPDIR="${TEST_TMPDIR:-$(mktemp -d /tmp/oc.XXXX)}"
fail=0
for f in $(find tests plugins components -name "*.test.mjs" | sort); do
  # Tests that import the plugin SDK (orca/testing) run through the Orca CLI, which provides it.
  if grep -q "from 'orca/testing'" "$f"; then
    dir=$(cd "$(dirname "$f")/.." && pwd)
    if out=$(perl -e 'alarm 300; exec @ARGV' "${ORCA_CLI:-orca}" plugin test "$dir" 2>&1); then echo "$f ℹ pass 1 ℹ fail 0"; else echo "$f ℹ pass 0 ℹ fail 1"; fail=1; fi
    continue
  fi
  out=$(perl -e 'alarm 120; exec @ARGV' node --test --test-timeout=60000 "$f" 2>&1)
  line=$(echo "$out" | grep -E "^ℹ (pass|fail)" | tr '\n' ' ')
  echo "$f $line"
  echo "$line" | grep -q "fail 0" || fail=1
done
exit $fail
