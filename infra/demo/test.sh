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
(DEMO_DOMAIN=https://demo.internal infra/demo/start.sh) 2>/dev/null && refused=no || refused=yes
expect "a start with an address and not a domain stops" yes "$refused"
expect "a start that stops leaves no settings" no "$([ -e .env ] && echo yes || echo no)"

infra/demo/start.sh
# The demo reads the certificate of Caddy only at its start.
docker compose restart --timeout 5 demo
port="$(docker compose port caddy 443)" port="${port##*:}"
get() { curl -sk --max-time 10 --resolve "$1:$port:127.0.0.1" "https://$1:$port$2" "${@:3}"; }
status() { get "$@" -o /dev/null -w '%{http_code}'; }
# Not `get | grep -q`: grep stops at the first match, and the pipe then fails when curl still writes.
finds_coffee() { [[ "$(get demo.internal '/search?q=coffee')" == *oak-coffee-table* ]] && echo yes || echo no; }
wait_for_coffee() { for _ in $(seq 60); do [ "$(finds_coffee)" = yes ] && return; sleep 1; done; }

wait_for_coffee
expect "the demo searches" yes "$(finds_coffee)"
expect "a shared link has a picture with the full address" yes \
  "$([[ "$(get demo.internal /)" == *'content="https://demo.internal/assets/'* ]] && echo yes || echo no)"
expect "Primrow is ready" 200 "$(status search.demo.internal /readyz)"
key="$(sed -n 's/^VITE_PRIMROW_KEY=//p' .env)"
expect "a browser searches in Primrow" 200 \
  "$(status search.demo.internal "/v1/search?q=coffee&locale=en&country=GB&key=$key")"
expect "only the owner can read the settings" 600 "$(stat -c %a .env 2>/dev/null || stat -f %Lp .env)"
expect "only Caddy has a public port" caddy \
  "$(docker compose ps --format '{{.Service}} {{.Publishers}}' | grep '0\.0\.0\.0' | cut -d' ' -f1)"

# One visitor writes 10 false addresses. If the system used them, each address would have its own limit,
# and none of them gets to it. Primrow refuses these requests quickly, because they have no language.
limited() {
  codes="$(for visitor in $(seq 10); do
    get "$1" "$2" -Z -H "X-Forwarded-For: 192.0.2.$visitor" -o /dev/null -w '%{http_code}\n' &
  done; wait)"
  grep -q 429 <<<"$codes" && echo yes || echo no
}
expect "a false address does not remove the limit of Primrow" yes \
  "$(limited search.demo.internal "/v1/search?key=$key&n=[1-100]")"
expect "a false address does not remove the limit of the demo" yes \
  "$(limited demo.internal '/search?q=coffee&n=[1-10]')"
# Without this setting, all visitors share one limit.
expect "Primrow knows that Caddy is in front of it" 1 \
  "$(docker compose exec -T server printenv TRUSTED_PROXIES)"
expect "the demo knows that Caddy is in front of it" 1 \
  "$(docker compose exec -T demo printenv TRUSTED_PROXIES)"

errors() { docker compose logs caddy | grep -c '"status":502' || true; }
errors_before="$(errors)"
docker compose stop --timeout 5 demo
expect "a visitor gets an error when the demo does not answer" 502 \
  "$(status demo.internal '/search?q=private-words')"
for _ in $(seq 10); do [ "$(errors)" -gt "$errors_before" ] && break; sleep 1; done
expect "Caddy writes the error into its log" yes "$([ "$(errors)" -gt "$errors_before" ] && echo yes || echo no)"
log="$(docker compose logs caddy)"
expect "the log has no address and no words of a visitor" no \
  "$(grep -qE 'private-words|remote_ip|client_ip' <<<"$log" && echo yes || echo no)"

before="$(cat .env)"
# Only this text, because a start that stops later also shows the text of Docker.
expect "a second start with a different domain stops before it changes something" \
  "This server has the domain demo.internal. To change it, change DEMO_DOMAIN and PUBLIC_URL in .env, and the DNS records." \
  "$( (DEMO_DOMAIN=other.internal infra/demo/start.sh) 2>&1 || true)"
DEMO_DOMAIN="" infra/demo/start.sh
expect "a second start keeps the store and its keys" "$before" "$(cat .env)"
wait_for_coffee
expect "the demo searches after a second start" yes "$(finds_coffee)"

secret_of_demo() { docker compose exec -T demo printenv PRIMROW_SECRET_KEY; }
lost="$(secret_of_demo)"
docker compose exec -T postgres psql -qU primrow -c "delete from api_key where type = 'secret'"
infra/demo/start.sh
expect "the demo gets a new key when the store does not know the old one" yes \
  "$([ "$(secret_of_demo)" != "$lost" ] && echo yes || echo no)"
wait_for_coffee
expect "the demo searches with its new key" yes "$(finds_coffee)"
