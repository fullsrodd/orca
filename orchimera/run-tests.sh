#!/bin/bash
# Runs every Orchimera plugin test file with a per-file time limit (two MCP server tests wait on stdin otherwise).
cd "$(dirname "$0")"
# Short base: the worker tests listen on Unix sockets (104-byte limit on macOS).
export TEST_TMPDIR="${TEST_TMPDIR:-$(mktemp -d /tmp/oc.XXXX)}"
fail=0
for f in $(find tests -name "*.test.mjs" | sort); do
  out=$(perl -e 'alarm 120; exec @ARGV' node --test --test-timeout=60000 "$f" 2>&1)
  line=$(echo "$out" | grep -E "^ℹ (pass|fail)" | tr '\n' ' ')
  echo "$f $line"
  echo "$line" | grep -q "fail 0" || fail=1
done
exit $fail
