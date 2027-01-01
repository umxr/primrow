#!/usr/bin/env bash
# Runs the checks, the smoke test and the security job on this computer, at the same time. Only GitHub runs
# the other tests of ci.yaml, such as "speed", "safari" and the tests of the servers.
set -uo pipefail
cd "$(dirname "$0")/.."

logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT
start=$SECONDS
./scripts/check.sh >"$logs/check" 2>&1 &
check=$!
(bun audit --audit-level high && bun scripts/check-lockfile.ts) >"$logs/security" 2>&1 &
security=$!
./scripts/smoke.sh >"$logs/smoke" 2>&1 &
smoke=$!

failed=()
finish() {
  if wait "$2"; then echo "ok: $1"; else
    failed+=("$1")
    echo "--- $1"
    tail -n 60 "$logs/$1"
  fi
}
finish check "$check"
finish security "$security"
finish smoke "$smoke"

if [ "${#failed[@]}" -gt 0 ]; then echo "CI FAILED: ${failed[*]}"; exit 1; fi
echo "CI passed in $((SECONDS - start)) seconds"
