#!/usr/bin/env bash
# Makes sure that Docker operates. A cloud machine has Docker, but does not start it.
set -euo pipefail

if docker info >/dev/null 2>&1; then exit 0; fi
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then echo "Docker does not operate. Start it."; exit 1; fi
(dockerd >/tmp/dockerd.log 2>&1 &)
for _ in $(seq 30); do
  if docker info >/dev/null 2>&1; then exit 0; fi
  sleep 1
done
echo "Docker did not start:"; tail -n 20 /tmp/dockerd.log; exit 1
