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
  if [ "$code" -ne 0 ]; then
    compose logs --tail 40 || true
    docker logs --tail 40 "$project-demo" || true
  fi
  docker rm --force "$project-demo" >/dev/null 2>&1 || true
  compose down --volumes --rmi local --timeout 5 >/dev/null 2>&1 || true
  docker rmi "$project-demo" "$project-seed" >/dev/null 2>&1 || true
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
build_demo() { docker build -q -f apps/demo/Dockerfile -t "$1" "${@:2}" . >/dev/null; }
in_demo() { docker exec "$project-demo" node -e "$1"; }
build_demo "$project-seed"
settings="$(docker run --rm --network "${project}_default" \
  -e DATABASE_URL=postgres://primrow:primrow@postgres:5432/primrow \
  "$project-seed" node apps/demo/seed.ts)"
setting() { sed -n "s/^$1=//p" <<<"$settings"; }
build_demo "$project-demo" --build-arg VITE_PRIMROW_URL=http://server:3000 \
  --build-arg "VITE_PRIMROW_KEY=$(setting VITE_PRIMROW_KEY)"
# A run that a person stopped with force can leave it.
docker rm --force "$project-demo" >/dev/null 2>&1 || true
docker run --detach --name "$project-demo" --network "${project}_default" \
  -e "PRIMROW_SECRET_KEY=$(setting PRIMROW_SECRET_KEY)" "$project-demo" >/dev/null
found=""
for _ in $(seq 30); do
  found="$(in_demo "
    const url = 'http://127.0.0.1:3001';
    const page = await (await fetch(url + '/search?q=coffee')).text();
    const script = await fetch(url + /\/assets\/[^\"]+\.js/.exec(page)[0]);
    const body = JSON.stringify({ giftsFirst: false, choices: { 'oak-coffee-table': 'pin' } });
    const headers = { 'content-type': 'application/json' };
    const rule = await fetch(url + '/rule?q=coffee', { method: 'POST', headers, body });
    console.log(script.status, (await rule.json()).products[0].id);
  " 2>/dev/null || true)"
  if [ "$found" = "200 oak-coffee-table" ]; then break; fi
  sleep 1
done
expect "the demo shows its pages and uses a rule" "200 oak-coffee-table" "$found"

compose stop --timeout 5 opensearch >/dev/null 2>&1
expect "the system reports a stopped search engine" 503 "$(status "$url/readyz")"
expect "the server continues to operate" 200 "$(status "$url/healthz")"
