#!/usr/bin/env bash
# Starts the full system in a separate Compose project, examines it, and removes it.
set -euo pipefail
cd "$(dirname "$0")/.."

# Each folder has its own project, and Docker selects a free port. Two agents can thus run this script
# at the same time, and a new run in the same folder removes what a stopped run left.
project="primrow-smoke-$(pwd -P | cksum | cut -d' ' -f1)"
export PRIMROW_PORT=0
compose() { docker compose -p "$project" -f compose.yaml "$@"; }
cleanup() {
  code=$?
  if [ "$code" -ne 0 ]; then compose logs --tail 40 || true; fi
  docker rm --force "$project-demo" >/dev/null 2>&1 || true
  compose down --volumes --rmi local --timeout 5 >/dev/null 2>&1 || true
  docker rmi "$project-demo" >/dev/null 2>&1 || true
  exit "$code"
}
trap cleanup EXIT

status() { curl -s -o /dev/null -w '%{http_code}' "$1"; }
expect() {
  if [ "$2" != "$3" ]; then echo "FAILED: $1 (expected $2, got $3)"; exit 1; fi
  echo "ok: $1"
}

compose up --build --detach --wait --wait-timeout 180
url="http://$(compose port server 3000)"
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

# The demo, as its guide tells. The first image makes the store, because the pages need its key.
demo() { docker run --rm --network "${project}_default" "$@"; }
build_demo() { docker build -q -f apps/demo/Dockerfile -t "$project-demo" "$@" . >/dev/null; }
build_demo
settings="$(demo -e DATABASE_URL=postgres://primrow:primrow@postgres:5432/primrow \
  "$project-demo" node apps/demo/seed.ts)"
key="$(sed -n 's/^VITE_PRIMROW_KEY=//p' <<<"$settings")"
build_demo --build-arg VITE_PRIMROW_URL=http://server:3000 --build-arg "VITE_PRIMROW_KEY=$key"
demo --detach --name "$project-demo" "$project-demo" >/dev/null
found=""
for _ in $(seq 30); do
  found="$(docker exec "$project-demo" node -e \
    "fetch('http://127.0.0.1:3001/search').then(r=>r.text()).then(t=>console.log(/110 products/.exec(t)?.[0]),()=>{})")"
  if [ "$found" = "110 products" ]; then break; fi
  sleep 1
done
expect "the demo shows its products" "110 products" "$found"

compose stop --timeout 5 opensearch >/dev/null 2>&1
expect "the system reports a stopped search engine" 503 "$(status "$url/readyz")"
expect "the server continues to operate" 200 "$(status "$url/healthz")"
