#!/usr/bin/env bash
# Runs start.sh in a copy of the repository, examines the HTTPS address and the copies, and removes
# everything. Caddy signs its own certificate for a domain that ends in .internal.
set -euo pipefail
cd "$(dirname "$0")/../.."

place="$(mktemp -d)"
export COMPOSE_PROJECT_NAME="primrow-store-test-$$" HTTP_PORT=0 HTTPS_PORT=0 PRIMROW_PORT=0 PRIMROW_COPIES="$place/copies"
receiver=""
cleanup() {
  code=$?
  cd "$place/server"
  if [ -n "$receiver" ]; then kill "$receiver" || true; fi
  if [ "$code" -ne 0 ] && [ -e .env ]; then docker compose logs --tail 30 || true; fi
  if [ -e .env ]; then docker compose down --volumes --rmi local --timeout 5 >/dev/null 2>&1 || true; fi
  cd / && rm -rf "$place"
  exit "$code"
}
trap cleanup EXIT
expect() {
  if [ "$2" != "$3" ]; then echo "FAILED: $1 (expected $2, got $3)"; exit 1; fi
  echo "ok: $1"
}
yes_if() { "$@" >/dev/null 2>&1 && echo yes || echo no; }

mkdir "$place/server" "$place/received"
git ls-files -z --cached --others --exclude-standard | tar --null -cf - -T - | tar -xf - -C "$place/server"
cd "$place/server"
# The server has a clone, and scripts/server.sh asks Git if an update is open.
git init --quiet

# Takes the place of AWS. It keeps each request, and refuses a file whose content does not agree with
# its signed checksum, as S3 does.
cat >"$place/receiver.mjs" <<'JS'
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const folder = process.argv[2];
const server = createServer(async (request, response) => {
  const body = Buffer.concat(await request.toArray());
  const checksum = createHash("sha256").update(body).digest("hex");
  const { authorization = "", "x-amz-content-sha256": signed } = request.headers;
  const isCopy = request.method === "PUT";
  const bad = existsSync(`${folder}/broken`) || (isCopy && signed !== checksum);
  writeFileSync(`${folder}/${isCopy ? "copy" : "signal"}.body`, body);
  writeFileSync(`${folder}/${isCopy ? "copy" : "signal"}.head`, `${request.url}\n${authorization}\n`);
  response.writeHead(bad ? 403 : 200).end("answer of AWS");
});
server.listen(0, "127.0.0.1", () => writeFileSync(`${folder}/port`, String(server.address().port)));
JS
node "$place/receiver.mjs" "$place/received" &
receiver=$!
# A busy computer of CI needed more than 5 seconds for the start of Node.
for _ in $(seq 300); do [ -s "$place/received/port" ] && break; kill -0 "$receiver"; sleep 0.1; done
aws="http://127.0.0.1:$(cat "$place/received/port")"

# `terraform test` cannot see these lines.
for file in main copies; do
  expect "Terraform refuses to delete the data ($file.tf)" 1 "$(grep -c '^ *prevent_destroy *= true$' "infra/modules/store/$file.tf")"
done
expect "no new version makes a new server" 1 \
  "$(grep -c 'ignore_changes *= \[user_data, blueprint_id, availability_zone\]' infra/modules/store/main.tf)"
# A setting that the owner forgets must not remove the DNS record of a store.
expect "the DNS zone has no default" 1 "$(grep -c 'get_env("PRIMROW_DNS_ZONE")$' infra/store/terragrunt.hcl)"
expect "Terraform keeps the DMARC rule of the owner" 1 "$(grep -c 'ignore_changes *= \[records, ttl\]' infra/modules/store/mail.tf)"
expect "the mail domain has no default" 1 "$(grep -c 'get_env("PRIMROW_MAIL_DOMAIN")$' infra/store/terragrunt.hcl)"

(infra/store/start.sh) 2>/dev/null && refused=no || refused=yes
expect "a start without a domain stops" yes "$refused"
expect "a start that stops leaves no settings" no "$(yes_if [ -e .env ])"

export PRIMROW_DOMAIN=search.primrow.internal COPIES_URL="$aws/bucket/" COPIES_KEY=AKIATEST:secret-of-copies METRICS_URL="$aws/"
infra/store/start.sh
# The next commands of a person know only the file.
unset PRIMROW_DOMAIN COPIES_URL COPIES_KEY METRICS_URL
status() {
  port="$(docker compose port caddy 443)" port="${port##*:}"
  curl -sk --max-time 10 --resolve "search.primrow.internal:$port:127.0.0.1" -o /dev/null -w '%{http_code}' "https://search.primrow.internal:$port$1"
}
for _ in $(seq 30); do [ "$(status /readyz)" = 200 ] && break; sleep 1; done
expect "Primrow is ready at its address" 200 "$(status /readyz)"
expect "the admin portal loads" 200 "$(status /)"
expect "only the owner can read the settings" 600 "$(stat -c %a .env 2>/dev/null || stat -f %Lp .env)"
expect "only Caddy has a public port" caddy \
  "$(docker compose ps --format '{{.Service}} {{.Publishers}}' | grep '0\.0\.0\.0' | cut -d' ' -f1)"
in_server() { docker compose exec -T server printenv "$1"; }
expect "Primrow knows its address" https://search.primrow.internal "$(in_server PUBLIC_URL)"
expect "Primrow knows that Caddy is in front of it" 1 "$(in_server TRUSTED_PROXIES)"
expect "the server does not know the key of the copies" no "$(yes_if in_server COPIES_KEY)"

# Primrow accepts 30 requests for a sign-in from one address. A person must not get a new limit with each
# address that they invent, so each of these ones asks only 10 times.
# There is no `wait`: the brackets wait for each curl, and Bash 5.2 can repeat a `wait` without an end here.
limited() {
  port="$(docker compose port caddy 443)" port="${port##*:}"
  codes="$(for person in $(seq 6); do
    curl -sk --max-time 20 --resolve "search.primrow.internal:$port:127.0.0.1" -H "X-Forwarded-For: 192.0.2.$person" \
      -H "Origin: https://search.primrow.internal" -X POST -o /dev/null -w '%{http_code}\n' \
      "https://search.primrow.internal:$port/auth/link?n=[1-10]" &
  done)"
  grep -q 429 <<<"$codes" && echo yes || echo no
}
# The sign-in needs a mail server, but these requests have no email address and send nothing.
SMTP_URL=smtp://127.0.0.1:1 EMAIL_FROM=test@example.com docker compose up --detach --wait server 2>/dev/null
expect "a false address does not remove the limit" yes "$(limited)"

errors() { docker compose logs caddy | grep -c '"status":502' || true; }
docker compose stop --timeout 5 server 2>/dev/null
expect "a shopper gets an error when Primrow does not answer" 502 "$(status '/v1/search?q=private-words')"
for _ in $(seq 10); do [ "$(errors)" -gt 0 ] && break; sleep 1; done
expect "Caddy writes the error into its log" yes "$(yes_if [ "$(errors)" -gt 0 ])"
log="$(docker compose logs caddy)"
expect "the log has no address and no words of a shopper" no "$(yes_if grep -E 'private-words|remote_ip|client_ip' <<<"$log")"
docker compose up --detach --wait 2>/dev/null

# Each user of a computer can read the words of a command.
mkdir "$place/bin"
printf '#!/bin/sh\necho "$@" >>"%s/words"\nexec %s "$@"\n' "$place" "$(command -v curl)" >"$place/bin/curl"
chmod +x "$place/bin/curl"
shown="$(PATH="$place/bin:$PATH" scripts/server.sh copy 2>&1; cat "$place/words")"
expect "the script uses curl" yes "$(yes_if grep -q "aws-sigv4" "$place/words")"
copy="$(find "$PRIMROW_COPIES" -name '*.dump')"
expect "the copy goes to a different place" yes "$(yes_if cmp "$copy" "$place/received/copy.body")"
expect "it has its own name there" "/bucket/$(basename "$copy")" "$(sed -n 1p "$place/received/copy.head")"
expect "the request has a signature for S3" yes \
  "$(yes_if grep -qE '^AWS4-HMAC-SHA256 Credential=AKIATEST/[0-9]+/[^/]+/[^/]+/aws4_request' "$place/received/copy.head")"
expect "AWS learns how much of the disk is free" yes \
  "$(yes_if grep -qE '^Action=PutMetricData&Version=2010-08-01&Namespace=Primrow&MetricData\.member\.1\.MetricName=DiskFree&MetricData\.member\.1\.Dimensions\.member\.1\.Name=Server&MetricData\.member\.1\.Dimensions\.member\.1\.Value=search\.primrow\.internal&MetricData\.member\.1\.Unit=Percent&MetricData\.member\.1\.Value=[0-9]+$' "$place/received/signal.body")"
expect "no command shows the key" no "$(yes_if grep -q secret-of-copies <<<"$shown")"

rm "$place/received/signal.body"
sleep 1 # The name of a copy has its second.
touch "$place/received/broken"
expect "a copy that AWS refuses is an error" no "$(yes_if scripts/server.sh copy)"
expect "the owner then gets an alert, because no signal comes" no "$(yes_if [ -e "$place/received/signal.body" ])"
expect "the copy stays on the server" 2 "$(find "$PRIMROW_COPIES" -name '*.dump' | wc -l | tr -d ' ')"
rm "$place/received/broken"

# An update writes a new Caddyfile.
sed 's/^\treverse_proxy/\theader X-Version second\n&/' infra/store/Caddyfile >"$place/Caddyfile" && mv "$place/Caddyfile" infra/store/Caddyfile
docker compose build caddy >/dev/null 2>&1
docker compose up --detach --wait >/dev/null 2>&1
version() {
  port="$(docker compose port caddy 443)" port="${port##*:}"
  curl -sk --max-time 10 --resolve "search.primrow.internal:$port:127.0.0.1" -D - -o /dev/null "https://search.primrow.internal:$port/readyz" | tr -d '\r' | sed -n 's/^x-version: //p'
}
for _ in $(seq 30); do [ -n "$(version)" ] && break; sleep 1; done
expect "an update also changes the settings of Caddy" second "$(version)"
cp infra/store/Caddyfile "$place/good"
printf 'other.example.com {\n\tno_such_setting\n}\n' >>infra/store/Caddyfile
expect "a Caddyfile with an error stops the build" no "$(yes_if docker compose build caddy)"
mv "$place/good" infra/store/Caddyfile

before="$(cat .env)"
PRIMROW_DOMAIN=other.internal infra/store/start.sh >/dev/null 2>&1
expect "a second start keeps the settings and the keys" "$before" "$(cat .env)"
