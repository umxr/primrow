#!/usr/bin/env bash
# Runs the system from the source files, with test services that are separate from your own.
#   scripts/stack.sh up     Start, or start again after a code change
#   scripts/stack.sh down   Stop, and delete the test data
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -d /opt/node24/bin ]; then export PATH="/opt/node24/bin:$PATH"; fi
port="${STACK_PORT:-13100}"
# These values replace the values in .env, so that test data never goes into your own services.
export POSTGRES_PASSWORD=primrow DEV_POSTGRES_PORT=15433 DEV_OPENSEARCH_PORT=19201
state=node_modules/.stack
compose() { docker compose -p primrow-stack -f compose.yaml -f compose.dev.yaml "$@"; }
stop_server() {
  if [ -f "$state/pid" ]; then kill "$(cat "$state/pid")" 2>/dev/null || true; fi
  rm -f "$state/pid"
}

case "${1:-}" in
  up)
    if ! docker info >/dev/null 2>&1; then
      # A cloud machine has Docker, but does not start it.
      if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then echo "Docker does not operate. Start it."; exit 1; fi
      (dockerd >/tmp/dockerd.log 2>&1 &)
      for _ in $(seq 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
    fi
    pnpm install --frozen-lockfile --prefer-offline >/dev/null
    mkdir -p "$state"
    stop_server
    compose up --detach --wait --wait-timeout 180 postgres opensearch
    pnpm build >/dev/null
    PORT="$port" ADMIN_DIR=apps/admin/dist \
      DATABASE_URL="postgres://primrow:primrow@127.0.0.1:$DEV_POSTGRES_PORT/primrow" \
      OPENSEARCH_URL="http://127.0.0.1:$DEV_OPENSEARCH_PORT" \
      nohup node apps/server/src/main.ts >"$state/server.log" 2>&1 </dev/null &
    echo $! >"$state/pid"
    for _ in $(seq 30); do
      if ! kill -0 "$(cat "$state/pid")" 2>/dev/null; then break; fi
      if curl -fs "http://127.0.0.1:$port/readyz" >/dev/null; then
        echo "Ready: http://127.0.0.1:$port  Log: $state/server.log"
        exit 0
      fi
      sleep 1
    done
    echo "The server did not start:"; cat "$state/server.log"; stop_server; exit 1
    ;;
  down)
    stop_server
    compose down --volumes --timeout 5
    ;;
  *) sed -n '2,4p' "$0"; exit 2 ;;
esac
