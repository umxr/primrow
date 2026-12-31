#!/usr/bin/env bash
# Runs start.sh in a copy of the repository, examines the HTTPS addresses, and removes everything.
# Caddy signs its own certificates for a domain that ends in .internal.
set -euo pipefail
cd "$(dirname "$0")/../.."

copy="$(mktemp -d)"
export COMPOSE_PROJECT_NAME="primrow-demo-test-$$" PRIMROW_DOMAIN=primrow.internal HTTP_PORT=0 HTTPS_PORT=0 PRIMROW_PORT=0
cleanup() {
  code=$?
  cd "$copy"
  if [ "$code" -ne 0 ] && [ -e .env ]; then docker compose logs --tail 30 || true; fi
  if [ -e .env ]; then docker compose down --volumes --rmi local --timeout 5 >/dev/null 2>&1 || true; fi
  cd / && rm -rf "$copy" "$copy.log"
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
  # Here, Caddy is also in front of the server for stores, which is a different computer in reality.
  caddy:
    command: caddy run --config /etc/caddy/test.Caddyfile --adapter caddyfile
    environment: { SSL_CERT_FILE: /data/caddy/pki/authorities/local/root.crt }
    volumes: ["./infra/demo/test.Caddyfile:/etc/caddy/test.Caddyfile:ro"]
    networks: { default: { aliases: [app.primrow.internal] } }
YAML
cat >infra/demo/test.Caddyfile <<'CADDY'
import /etc/caddy/Caddyfile
app.primrow.internal {
	log {
		output file /tmp/stores.log
	}
	reverse_proxy server:3000
}
CADDY
export COMPOSE_FILE=compose.yaml:infra/demo/compose.yaml:infra/demo/compose.test.yaml

(unset PRIMROW_DOMAIN && infra/demo/start.sh) 2>/dev/null && refused=no || refused=yes
expect "a start without a domain stops" yes "$refused"
(PRIMROW_DOMAIN=https://primrow.internal infra/demo/start.sh) 2>/dev/null && refused=no || refused=yes
expect "a start with an address and not a domain stops" yes "$refused"
expect "a start that stops leaves no settings" no "$([ -e .env ] && echo yes || echo no)"
echo "PUBLIC_URL=https://search.demo.primrow.internal" >.env
infra/demo/start.sh 2>/dev/null && refused=no || refused=yes
expect "a start with the settings of an older version stops" yes "$refused"
rm .env

infra/demo/start.sh | tee "$copy.log"
expect "the search is fast before the demo opens" 1 "$(grep -c '^The search is fast after' "$copy.log")"
# The demo reads the certificate of Caddy only at its start.
docker compose restart --timeout 5 demo
# The content, the status, or the address of a redirect.
get() { curl -sk --max-time 10 --resolve "$1:$port:127.0.0.1" "https://$1:$port$2" "${@:3}"; }
status() { get "$@" -o /dev/null -w '%{http_code}'; }
goes_to() { get "$@" -o /dev/null -w '%{http_code} %{redirect_url}' | sed "s/:$port//"; }
# Not `get | grep -q`: grep stops at the first match, and the pipe then fails when curl still writes.
finds_coffee() { [[ "$(get primrow.internal '/demo/search?q=coffee')" == *oak-coffee-table* ]] && echo yes || echo no; }
# A start can make a new container for Caddy, and Docker then selects a different port.
wait_for_coffee() {
  port="$(docker compose port caddy 443)" port="${port##*:}"
  for _ in $(seq 60); do [ "$(finds_coffee)" = yes ] && return; sleep 1; done
}

wait_for_coffee
expect "the demo searches" yes "$(finds_coffee)"
expect "the pictures of the products are below the demo" yes \
  "$([[ "$(get primrow.internal '/demo/search?q=coffee')" == *'src="/demo/pictures/oak-coffee-table.svg"'* ]] && echo yes || echo no)"
expect "a shared link has a picture with the full address" yes \
  "$([[ "$(get primrow.internal /demo)" == *'content="https://primrow.internal/demo/assets/'* ]] && echo yes || echo no)"
expect "the domain has the home page" yes \
  "$([[ "$(get primrow.internal /)" == *'You decide the first row'* ]] && echo yes || echo no)"
has() { [[ "$(get primrow.internal "$1")" == *"$2"* ]] && echo yes || echo no; }
header() { get primrow.internal "$1" -o /dev/null -w "%header{$2}"; }
for page in / /index.html /status/; do
  expect "the page $page loads no file of a different company" \
    "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" \
    "$(header "$page" content-security-policy)"
done
for host in primrow.internal api.primrow.internal demo.primrow.internal www.primrow.internal; do
  expect "a browser then uses only HTTPS for $host" max-age=31536000 \
    "$(get "$host" / -o /dev/null -w '%header{strict-transport-security}')"
done
for page in / /demo /docs/rules/; do
  expect "a browser does not guess the type of $page" nosniff "$(header "$page" x-content-type-options)"
done
expect "a browser asks for a new home page after a release" no-cache "$(header / cache-control)"
for page in /demo /docs/rules/ /status/unknown; do
  expect "the rules of the home page do not change $page" "" "$(header "$page" content-security-policy)"
done
# Each file and each link of the two pages, their fonts, and the picture of a shared link. Not the addresses of
# other sites.
addresses() {
  page="$(get primrow.internal /)$(get primrow.internal /status/)"
  grep -oE '(href|src)="[^":#]+["#]|content="https://primrow.com/[^"]+"' <<<"$page"
  for style in $(grep -oE '/_astro/[^"]+\.css' <<<"$page"); do
    get primrow.internal "$style" | grep -oE 'url\("?/[^")]+[")]' | sed 's|url("*|"|'
  done
}
for link in $(addresses | sed -E 's|.$||; s|.*"(https://primrow.com)?/?|/|' | sort -u); do
  case "$link" in
    /docs) ;; # The next checks examine it.
    *) expect "the pages find $link" 200 "$(status primrow.internal "$link")" ;;
  esac
done
expect "an old link still finds its page" "301 https://primrow.internal/demo/search?q=red%20mug" \
  "$(goes_to demo.primrow.internal '/search?q=red%20mug')"
expect "the address with www goes to the domain" "301 https://primrow.internal/docs/rules/" \
  "$(goes_to www.primrow.internal /docs/rules/)"
expect "an unknown page is not a page of the demo" 404 "$(status primrow.internal /search)"
expect "an unknown page is not empty" yes "$(has /search 'This page does not exist')"
expect "the domain has the documentation" yes "$(has /docs/ '<title>Documentation of Primrow | Primrow</title>')"
expect "an old link to the documentation still finds its page" "301 https://primrow.internal/docs/rules/" \
  "$(goes_to primrow.internal /docs/rules.html)"
expect "the documentation has the page of the old link" yes \
  "$(has /docs/rules/ '<title>Pin, boost, bury and hide products | Primrow</title>')"
expect "the search of the documentation has its data" 200 "$(status primrow.internal /pagefind/pagefind-entry.json)"
expect "a browser asks for new documentation after a release" no-cache "$(header /docs/rules/ cache-control)"
expect "the documentation is compressed" gzip \
  "$(get primrow.internal /docs/api/ -H 'Accept-Encoding: gzip' -o /dev/null -w '%header{content-encoding}')"
for page in /docs/unknown /docs/unknown/ /_astro/; do
  expect "$page is not a page of the documentation" 404 "$(status primrow.internal "$page")"
  expect "the documentation has its own page for $page" yes "$(has "$page" 'the start of the documentation')"
done
known="$(header /docs/unknown etag)"
expect "Safari, which asks with the known version, also gets the page for an unknown address" yes \
  "$([[ -n "$known" && "$(get primrow.internal /docs/unknown -H "If-None-Match: $known")" == *'the start of the documentation'* ]] && echo yes || echo no)"
expect "the short address of the documentation operates" "308 https://primrow.internal/docs/" \
  "$(goes_to primrow.internal /docs)"
expect "Primrow is ready" 200 "$(status api.primrow.internal /readyz)"
expect "the status page has a short address" "308 https://primrow.internal/status/" "$(goes_to primrow.internal /status)"
expect "the status page knows that the server for stores operates" \
  '{"ready":true,"dependencies":{"database":"up","search":"up"}} 200' \
  "$(get primrow.internal '/status/now?a=b' -w ' %{http_code}')"
expect "the status page knows the time of the answer" yes \
  "$([[ "$(header /status/now x-answer-ms)" =~ ^[0-9.]+$ ]] && echo yes || echo no)"
get primrow.internal '/status/now?private=1' -X GET -d private -H 'Cookie: private=1' -H 'X-Private: 1' -o /dev/null
# The method, the address, the names of the headers, and the size of the body.
expect "the server for stores gets no data of the visitor" 'GET /readyz Accept-Encoding,User-Agent 0' \
  "$(docker compose exec -T caddy tail -n 1 /tmp/stores.log |
    jq -r '"\(.request.method) \(.request.uri) \(.request.headers | keys | join(",")) \(.bytes_read)"')"
expect "the server for stores sets no rules for this domain" ' application/json' \
  "$(header /status/now referrer-policy) $(header /status/now content-type)"
expect "a browser keeps no old status" no-store "$(header /status/now cache-control)"
key="$(sed -n 's/^VITE_PRIMROW_KEY=//p' .env)"
expect "a browser searches in Primrow" 200 \
  "$(status api.primrow.internal "/v1/search?q=coffee&locale=en&country=GB&key=$key")"
expect "only the owner can read the settings" 600 "$(stat -c %a .env 2>/dev/null || stat -f %Lp .env)"
expect "only Caddy has a public port" caddy \
  "$(docker compose ps --format '{{.Service}} {{.Publishers}}' | grep '0\.0\.0\.0' | cut -d' ' -f1)"

# One visitor writes 10 false addresses. If the system used them, each address would have its own limit,
# and none of them gets to it. Primrow refuses these requests quickly, because they have no language.
# There is no `wait`: the brackets wait for each curl, and Bash 5.2 can repeat a `wait` without an end here.
limited() {
  codes="$(for visitor in $(seq 10); do
    get "$1" "$2" -Z -H "X-Forwarded-For: 192.0.2.$visitor" -o /dev/null -w '%{http_code}\n' &
  done)"
  grep -q 429 <<<"$codes" && echo yes || echo no
}
expect "a false address does not remove the limit of Primrow" yes \
  "$(limited api.primrow.internal "/v1/search?key=$key&n=[1-100]")"
expect "a false address does not remove the limit of the demo" yes \
  "$(limited primrow.internal '/demo/search?q=coffee&n=[1-10]')"
# Without this setting, all visitors share one limit.
expect "Primrow knows that Caddy is in front of it" 1 \
  "$(docker compose exec -T server printenv TRUSTED_PROXIES)"
expect "the demo knows that Caddy is in front of it" 1 \
  "$(docker compose exec -T demo printenv TRUSTED_PROXIES)"

# Both servers have this command. On the demo, it would lose the settings of infra/demo/compose.yaml.
expect "the update command for stores refuses a server of the demo" \
  "This is a server of the public demo. infra/README.md tells how to release the demo. Nothing changed." \
  "$( (scripts/server.sh update) 2>&1 || true)"

docker compose stop --timeout 5 opensearch
expect "the status page knows that the search stopped" \
  '{"ready":false,"dependencies":{"database":"up","search":"down"}} 503' \
  "$(get primrow.internal /status/now -w ' %{http_code}')"
docker compose stop --timeout 5 server
expect "the status page knows that the server for stores stopped" 502 "$(status primrow.internal /status/now)"
expect "the status page also opens then" 200 "$(status primrow.internal /status/)"

errors() { docker compose logs caddy | grep -c '"status":502' || true; }
errors_before="$(errors)"
docker compose stop --timeout 5 demo
expect "a visitor gets an error when the demo does not answer" 502 \
  "$(status primrow.internal '/demo/search?q=private-words')"
for _ in $(seq 10); do [ "$(errors)" -gt "$errors_before" ] && break; sleep 1; done
expect "Caddy writes the error into its log" yes "$([ "$(errors)" -gt "$errors_before" ] && echo yes || echo no)"
log="$(docker compose logs caddy)"
expect "the log has no address and no words of a visitor" no \
  "$(grep -qE 'private-words|remote_ip|client_ip' <<<"$log" && echo yes || echo no)"

before="$(cat .env)"
# Only this text, because a start that stops later also shows the text of Docker.
expect "a second start with a different domain stops before it changes something" \
  "This server has the domain primrow.internal. To change it, change PRIMROW_DOMAIN and PUBLIC_URL in .env, and the DNS records." \
  "$( (PRIMROW_DOMAIN=other.internal infra/demo/start.sh) 2>&1 || true)"
# An update writes a new Caddyfile.
sed 's/^\treverse_proxy/\theader X-Version second\n&/' infra/demo/Caddyfile >Caddyfile.new && mv Caddyfile.new infra/demo/Caddyfile
PRIMROW_DOMAIN="" infra/demo/start.sh
expect "a second start keeps the store and its keys" "$before" "$(cat .env)"
wait_for_coffee
expect "a second start uses the new rules of Caddy" second \
  "$(get api.primrow.internal /readyz -o /dev/null -w '%header{x-version}')"
expect "the demo searches after a second start" yes "$(finds_coffee)"

secret_of_demo() { docker compose exec -T demo printenv PRIMROW_SECRET_KEY; }
lost="$(secret_of_demo)"
docker compose exec -T postgres psql -qU primrow -c "delete from api_key where type = 'secret'"
infra/demo/start.sh
expect "the demo gets a new key when the store does not know the old one" yes \
  "$([ "$(secret_of_demo)" != "$lost" ] && echo yes || echo no)"
wait_for_coffee
expect "the demo searches with its new key" yes "$(finds_coffee)"
