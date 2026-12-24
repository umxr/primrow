#!/usr/bin/env bash
# Starts the full system in a separate Compose project, examines it, and removes it.
set -euo pipefail
cd "$(dirname "$0")/.."

export PRIMROW_PORT="${SMOKE_PORT:-13000}"
url="http://127.0.0.1:$PRIMROW_PORT"
compose() { docker compose -p primrow-smoke -f compose.yaml "$@"; }
cleanup() {
  code=$?
  if [ "$code" -ne 0 ]; then compose logs --tail 40 || true; fi
  compose down --volumes --timeout 5 >/dev/null 2>&1 || true
  exit "$code"
}
trap cleanup EXIT

status() { curl -s -o /dev/null -w '%{http_code}' "$1"; }
expect() {
  if [ "$2" != "$3" ]; then echo "FAILED: $1 (expected $2, got $3)"; exit 1; fi
  echo "ok: $1"
}

compose up --build --detach --wait --wait-timeout 180
expect "the system is ready" 200 "$(status "$url/readyz")"
expect "the admin page loads" 200 "$(status "$url/")"
expect "the API description loads" 200 "$(status "$url/openapi.json")"

# The engine must not keep the text that a shopper writes, because it can contain an email address.
engine() { compose exec -T opensearch curl -s "http://127.0.0.1:9200/$1"; }
engine "_search?q=shopper-text" >/dev/null
sleep 10 # The statistics of the engine need up to 5 seconds.
for type in latency cpu memory; do
  kept="$(engine "_insights/top_queries?type=$type")"
  expect "the engine keeps no search of a shopper ($type)" '{"top_queries":[]}' "$kept"
done

compose stop --timeout 5 opensearch >/dev/null 2>&1
expect "the system reports a stopped search engine" 503 "$(status "$url/readyz")"
expect "the server continues to operate" 200 "$(status "$url/healthz")"
