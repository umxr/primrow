#!/usr/bin/env bash
# Runs start.sh in a copy of the repository, examines the HTTPS addresses, and removes everything.
# Caddy signs its own certificates for a domain that ends in .internal.
set -euo pipefail
cd "$(dirname "$0")/../.."

copy="$(mktemp -d)"
export COMPOSE_PROJECT_NAME="primrow-demo-test-$$" DEMO_DOMAIN=demo.internal HTTP_PORT=0 HTTPS_PORT=0 PRIMROW_PORT=0
cleanup() {
  code=$?
  cd "$copy"
  if [ "$code" -ne 0 ] && [ -e .env ]; then docker compose logs --tail 30 || true; fi
  if [ -e .env ]; then docker compose down --volumes --rmi local --timeout 5 >/dev/null 2>&1 || true; fi
  cd / && rm -rf "$copy"
  exit "$code"
}
trap cleanup EXIT
expect() {
  if [ "$2" != "$3" ]; then echo "FAILED: $1 (expected $2, got $3)"; exit 1; fi
  echo "ok: $1"
}

git ls-files -z --cached --others --exclude-standard | tar --null -cf - -T - | tar -xf - -C "$copy"
cd "$copy"
# The demo does not know the authority of these certificates. On a real server, all browsers know it.
cat >infra/demo/compose.test.yaml <<'YAML'
services:
  demo:
    environment: { NODE_EXTRA_CA_CERTS: /caddy/caddy/pki/authorities/local/root.crt }
    user: root
    volumes: ["caddy:/caddy:ro"]
YAML
export COMPOSE_FILE=compose.yaml:infra/demo/compose.yaml:infra/demo/compose.test.yaml

(unset DEMO_DOMAIN && infra/demo/start.sh) 2>/dev/null && refused=no || refused=yes
expect "a start without a domain stops" yes "$refused"
expect "a start that stops leaves no settings" no "$([ -e .env ] && echo yes || echo no)"

infra/demo/start.sh
# The demo reads the certificate of Caddy only at its start.
docker compose restart --timeout 5 demo
port="$(docker compose port caddy 443)" port="${port##*:}"
get() { curl -sk --max-time 10 --resolve "$1:$port:127.0.0.1" "https://$1:$port$2" "${@:3}"; }
status() { get "$@" -o /dev/null -w '%{http_code}'; }
finds_coffee() { get demo.internal '/search?q=coffee' | grep -q oak-coffee-table && echo yes || echo no; }
wait_for_coffee() { for _ in $(seq 60); do [ "$(finds_coffee)" = yes ] && return; sleep 1; done; }

wait_for_coffee
expect "the demo searches" yes "$(finds_coffee)"
expect "Primrow is ready" 200 "$(status search.demo.internal /readyz)"
key="$(sed -n 's/^VITE_PRIMROW_KEY=//p' .env)"
search="/v1/search?q=coffee&key=$key"
expect "a browser searches in Primrow" 200 "$(status search.demo.internal "$search")"
expect "only the owner can read the settings" 600 "$(stat -c %a .env 2>/dev/null || stat -f %Lp .env)"
expect "only Caddy has a public port" caddy \
  "$(docker compose ps --format '{{.Service}} {{.Publishers}}' | grep '0\.0\.0\.0' | cut -d' ' -f1)"

# A visitor writes a false address. Without the true one, each request looks like a new visitor.
limited=no
for part in $(seq 8); do
  codes="$(for at in $(seq 60); do
    status search.demo.internal "$search" -H "X-Forwarded-For: 192.0.2.$((part * 20 + at % 20))" &
    echo
  done; wait)"
  if grep -q 429 <<<"$codes"; then limited=yes; break; fi
done
expect "a false address does not remove the limit" yes "$limited"

before="$(cat .env)"
infra/demo/start.sh
expect "a second start keeps the store and its keys" "$before" "$(cat .env)"
wait_for_coffee
expect "the demo searches after a second start" yes "$(finds_coffee)"
