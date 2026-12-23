#!/usr/bin/env bash
# Runs each check that a pull request must pass, except the slow ones (see ci.yaml).
# Works from a fresh clone. The Stop hook and CI use this script.
set -uo pipefail
cd "$(dirname "$0")/.."

# Claude Code cloud machines have Node 24, but Node 22 is the default there.
node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if [ "$(node_major)" -lt 24 ] && [ -d /opt/node24/bin ]; then export PATH="/opt/node24/bin:$PATH"; fi
if [ "$(node_major)" -lt 24 ]; then echo "FAILED: Node 24 or later is necessary"; exit 1; fi

if ! pnpm install --frozen-lockfile --prefer-offline; then echo "FAILED: install"; exit 1; fi

logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT
checks=(lint typecheck test build)
pids=()
for check in "${checks[@]}"; do
  pnpm "$check" >"$logs/$check" 2>&1 &
  pids+=($!)
done

failed=()
for i in "${!checks[@]}"; do
  if wait "${pids[$i]}"; then
    echo "ok: ${checks[$i]}"
  else
    failed+=("${checks[$i]}")
    echo "--- ${checks[$i]}"
    tail -n 60 "$logs/${checks[$i]}"
  fi
done

if [ "${#failed[@]}" -gt 0 ]; then echo "FAILED: ${failed[*]}"; exit 1; fi
echo "All checks passed"
