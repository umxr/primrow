#!/usr/bin/env bash
# Runs start.sh in a copy of the repository, examines the HTTPS address and the copies, and removes
# everything. Caddy signs its own certificate for a domain that ends in .internal.
set -euo pipefail
cd "$(dirname "$0")/../.."

place="$(mktemp -d)"
export COMPOSE_PROJECT_NAME="primrow-store-test-$$" HTTP_PORT=0 HTTPS_PORT=0 PRIMROW_PORT=0 PRIMROW_COPIES="$place/a&b|copies"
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
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const folder = process.argv[2];
const server = createServer(async (request, response) => {
  const body = Buffer.concat(await request.toArray());
  const checksum = createHash("sha256").update(body).digest("hex");
  const { authorization = "", "x-amz-content-sha256": signed, "x-amz-target": target = "" } = request.headers;
  // The app of a merchant, which the owner sent.
  const app = `${folder}/app`;
  if (target.endsWith(".GetParametersByPath")) {
    const Value = existsSync(app) ? readFileSync(app, "utf8") : "";
    const Name = `/primrow-store/app/${createHash("sha256").update(Value).digest("hex").slice(0, 16)}`;
    const Parameters = Value ? [{ DataType: "text", Name, Type: "SecureString", Value, Version: 1 }] : [];
    return response.end(JSON.stringify({ Parameters }));
  }
  if (target.endsWith(".DeleteParameter")) {
    rmSync(app);
    return response.end("{}");
  }
  const isCopy = request.method === "PUT";
  const name = isCopy ? "copy" : body.includes("Action=Publish") ? "alert" : "signal";
  // SNS accepts 256 KB.
  const message = name === "alert" ? (new URLSearchParams(body.toString()).get("Message") ?? "") : "";
  const bad =
    existsSync(`${folder}/broken`) ||
    existsSync(`${folder}/broken-${name}`) ||
    (isCopy && signed !== checksum) ||
    Buffer.byteLength(message) > 256 * 1024;
  if (message && !bad) appendFileSync(`${folder}/emails`, `${JSON.stringify(message)}\n`);
  writeFileSync(`${folder}/${name}.body`, body);
  writeFileSync(`${folder}/${name}.head`, `${request.url}\n${authorization}\n`);
  const isMoved = isCopy && existsSync(`${folder}/moved`);
  response.writeHead(bad ? 403 : isMoved ? 307 : 200).end("answer of AWS");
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

export PRIMROW_DOMAIN=search.primrow.internal COPIES_URL="$aws/bucket/" COPIES_KEY=AKIATEST:secret-of-copies METRICS_URL="$aws/" \
  ALERTS_URL="$aws/" ALERTS_TOPIC=arn:aws:sns:eu-west-2:123456789012:primrow-store
# Docker Hub does not answer for a moment, or for a long time. This `sleep` needs no time.
mkdir "$place/away"
printf '#!/bin/sh\ncase "$*" in "compose up"*) echo try >>"%s"; [ ! -e "%s" ] && grep -qx tried "%s" || { echo tried >>"%s"; exit 1; } ;; esac\nexec %s "$@"\n' \
  "$place/tries" "$place/no-hub" "$place/tries" "$place/tries" "$(command -v docker)" >"$place/away/docker"
printf '#!/bin/sh\n' >"$place/away/sleep"
chmod +x "$place/away/docker" "$place/away/sleep"
touch "$place/no-hub"
expect "a start without Docker Hub ends with an error" no "$(PATH="$place/away:$PATH" yes_if infra/store/start.sh)"
expect "it tried 3 times" 3 "$(grep -c '^try$' "$place/tries")"
rm "$place/tries" "$place/no-hub"
PATH="$place/away:$PATH" infra/store/start.sh
expect "the first start tries again" 2 "$(grep -c '^try$' "$place/tries")"
# The next commands of a person know only the file.
unset PRIMROW_DOMAIN COPIES_URL COPIES_KEY METRICS_URL ALERTS_URL ALERTS_TOPIC
# The second argument tells curl what to write. More arguments go to curl.
ask() {
  port="$(docker compose port caddy 443)" port="${port##*:}"
  curl -sk --max-time 10 --resolve "search.primrow.internal:$port:127.0.0.1" -o /dev/null -w "$2" "${@:3}" "https://search.primrow.internal:$port$1"
}
status() { ask "$1" '%{http_code}'; }
for _ in $(seq 30); do [ "$(status /readyz)" = 200 ] && break; sleep 1; done
expect "Primrow is ready at its address" 200 "$(status /readyz)"
expect "the admin portal loads" 200 "$(status /)"
expect "a browser then uses only HTTPS" max-age=31536000 "$(ask / '%header{strict-transport-security}')"
expect "a new image of PostgreSQL has the same Debian" postgres:18-trixie "$(docker compose config --images postgres)"
# A new server of AWS has little computing power. OpenSearch was too slow there, and Primrow did not start.
expect "each service has 10 minutes for its start" "10m0s 10m0s 10m0s" "$(docker compose config --format json |
  node -e 'const { services } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    console.log(["server", "postgres", "opensearch"].map((name) => services[name].healthcheck.start_period).join(" "))')"
expect "only the owner can read the settings" 600 "$(stat -c %a .env 2>/dev/null || stat -f %Lp .env)"
expect "only Caddy has a public port" caddy \
  "$(docker compose ps --format '{{.Service}} {{.Publishers}}' | grep '0\.0\.0\.0' | cut -d' ' -f1)"
in_server() { docker compose exec -T server printenv "$1"; }
expect "Primrow knows its address" https://search.primrow.internal "$(in_server PUBLIC_URL)"
expect "Primrow knows that Caddy is in front of it" 1 "$(in_server TRUSTED_PROXIES)"
expect "one store cannot fill the disk with events" 20000 "$(in_server MAX_EVENTS_PER_DAY)"
expect "all stores together cannot fill it" 5000000 "$(in_server MAX_KEPT_EVENTS)"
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
# This `df` tells how much of the disk is in use, because the real one depends on the computer of the test.
mkdir "$place/disk"
disk_has() {
  printf '#!/bin/sh\necho "Filesystem Blocks Used Available Capacity Mounted"\necho "/dev/disk 100 0 0 %s%% /"\n' "$1" >"$place/disk/df"
  chmod +x "$place/disk/df"
}
cp "$place/away/sleep" "$place/disk"
copy() { PATH="$place/disk:$PATH" scripts/server.sh copy; }
kept() { find "$PRIMROW_COPIES" -name '*.dump' | wc -l | tr -d ' '; }
disk_has 80
touch "$place/received/broken"
expect "a copy that AWS refuses is an error" no "$(yes_if copy)"
expect "the owner then gets an alert, because no signal comes" no "$(yes_if [ -e "$place/received/signal.body" ])"
expect "the copy stays on the server" 2 "$(kept)"
for day in $(seq 10 28); do touch "$PRIMROW_COPIES/2020-01-$day-030000.dump" "$PRIMROW_COPIES/2020-02-$day-030000.dump"; done
sleep 1
expect "AWS also refuses the next copy" no "$(yes_if copy)"
expect "more of the older ones stay, but not all" "28 no yes" \
  "$(kept) $(yes_if [ -e "$PRIMROW_COPIES/2020-01-22-030000.dump" ]) $(yes_if [ -e "$PRIMROW_COPIES/2020-01-23-030000.dump" ])"

# A person selects the oldest copy, while the only copies are here.
cp "$copy" "$PRIMROW_COPIES/2020-01-23-030000.dump"
sleep 1
PATH="$place/disk:$PATH" scripts/server.sh restore "$PRIMROW_COPIES/2020-01-23-030000.dump" 2>/dev/null
expect "a restore deletes no copy that is only here, and not the selected one" "28 yes" \
  "$(kept) $(yes_if [ -e "$PRIMROW_COPIES/2020-01-23-030000.dump" ])"

# A full disk stops PostgreSQL, and a new copy then has no place.
disk_has 81
touch "$place/no-copy"
printf '#!/bin/sh\ncase "$*" in *pg_dump*) [ ! -e "%s/no-copy" ] || exit 1 ;; esac\nexec %s "$@"\n' "$place" "$(command -v docker)" >"$place/disk/docker"
chmod +x "$place/disk/docker"
expect "a disk without a place for the copy is an error" no "$(yes_if copy)"
expect "the server gets this place back, and keeps the newest 14" 14 "$(kept)"
rm "$place/no-copy" "$place/received/broken"
disk_has 80
for day in $(seq 10 28); do touch "$PRIMROW_COPIES/2020-01-$day-030000.dump"; done
expect "the next copy arrives" yes "$(yes_if copy)"
expect "S3 has the first copy, so the server deletes it, and keeps the others of the newest 14" "13 no" \
  "$(kept) $(yes_if [ -e "$copy" ])"

# S3 does not have the 12 older ones. They stay until 14 newer copies exist, also when S3 has all of these.
printf '#!/bin/sh\ncat "%s/now"\n' "$place" >"$place/disk/date"
chmod +x "$place/disk/date"
copy_at() {
  echo "$1" >"$place/now"
  copy >/dev/null 2>&1
}
for day in 10 11 12; do copy_at "2098-01-$day-030000"; done
newest() { find "$PRIMROW_COPIES" -name '2098-*.dump' -exec basename {} \; | sort | tr '\n' ' '; }
expect "the server keeps only the newest 3 that S3 has" \
  "2098-01-10-030000.dump 2098-01-11-030000.dump 2098-01-12-030000.dump " "$(newest)"
expect "the ones that S3 does not have stay" 12 "$(kept)"
touch "$place/received/broken"
copy_at "2098-01-13-030000" || true
rm "$place/received/broken"
for day in $(seq 14 24); do copy_at "2098-01-$day-030000"; done
expect "14 copies later, the oldest ones are not on the server" \
  "2098-01-13-030000.dump 2098-01-22-030000.dump 2098-01-23-030000.dump 2098-01-24-030000.dump " "$(newest)"
expect "no copy stays without an end" 4 "$(kept)"

touch "$place/received/moved"
echo "2098-01-25-030000" >"$place/now"
answer="$(copy 2>&1 || true)"
expect "only the status 200 tells that S3 has the copy, and the log has the other one" yes "$(yes_if grep -q "AWS answered with the status 307" <<<"$answer")"
expect "that copy is not in the list of the copies in S3" no "$(yes_if grep -q 2098-01-25 "$PRIMROW_COPIES/.sent")"
rm "$place/received/moved"
copy_at "2020-01-01-030000"
expect "the last copy stays also when the clock is wrong" yes "$(yes_if [ -e "$PRIMROW_COPIES/2020-01-01-030000.dump" ])"
# S3 also refuses a request with a wrong time, so these copies are only here.
touch "$place/received/broken"
for hour in $(seq 10 27); do copy_at "2020-01-02-${hour}0000" || true; done
rm "$place/received/broken"
expect "the refused copies then stay too" 18 "$(find "$PRIMROW_COPIES" -name '2020-01-02-*.dump' | wc -l | tr -d ' ')"
# The clock goes back to a time that already has a copy. S3 has this name, but not this content.
touch "$place/received/broken"
copy_at "2098-01-24-030000" || true
rm "$place/received/broken"
for day in 26 27 28; do copy_at "2098-01-$day-030000"; done
expect "a refused copy stays also when S3 has an older one with its name" yes "$(yes_if [ -e "$PRIMROW_COPIES/2098-01-24-030000.dump" ])"
# A person deletes the old bucket and uses a new one, which has none of the copies.
before="$(find "$PRIMROW_COPIES" -name '2098-*.dump' | wc -l | tr -d ' ')"
sed "s|^COPIES_URL=.*|COPIES_URL=$aws/new/|" .env >"$place/env" && cat "$place/env" >.env
for day in 29 30; do copy_at "2098-01-$day-030000"; done
expect "a copy that is not in the present bucket stays" "$((before + 2))" "$(find "$PRIMROW_COPIES" -name '2098-*.dump' | wc -l | tr -d ' ')"
rm "$place/disk/date"

# One store with a failed import. The server has no app, so nothing changes this state.
sql() { docker compose exec -T postgres psql -U primrow -qAt -v ON_ERROR_STOP=1 -c "$1"; }
store=11111111-2222-4333-8444-555555555555
sql "insert into store values ('$store', 'en');
  insert into shopify_shop values ('private-name.myshopify.com', '$store');
  insert into shopify_installation values ('private-name.myshopify.com', 'app', '', now(), '{}', now(), now(), now());
  insert into shopify_import (shop, client_id, run_id, started_at, attempts, state, next_import_at)
    values ('private-name.myshopify.com', 'app', gen_random_uuid(), now(), 0,
      '{\"step\": \"failed\", \"reason\": \"bulk_access_denied\"}', now() + interval '1 day')"
for _ in $(seq 30); do shown="$(scripts/server.sh stores || true)"; grep -q 'ready$' <<<"$shown" && break; sleep 1; done
expect "the operator sees the store and its shop" yes \
  "$(yes_if grep -E "^problem +$store +private-name.myshopify.com +failed \(bulk_access_denied\)" <<<"$shown")"
expect "the command shows its result to a monitor" no "$(yes_if scripts/server.sh stores)"

received() { [ -e "$place/received/$1.body" ] && node -e '
  console.log(new URLSearchParams(require("node:fs").readFileSync(process.argv[1], "utf8")).get(process.argv[2]))' \
  "$place/received/$1.body" "$2"; }
# Each number with 13 digits in the memory of the check is a time in milliseconds.
pass_time() {
  node -e 'const fs = require("node:fs"); const [file, minutes] = process.argv.slice(1);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\b\d{13}\b/g, (time) => time - minutes * 60000));' \
    .git/primrow-stores "$1"
}
check() { rm -f "$place/received/alert.body" "$place/received/signal.body"; scripts/server.sh watch 2>&1; }
expect "a new problem gives no message for some minutes" "" "$(check)"
expect "AWS learns that the server examined the stores" "StoresChecked 1 search.primrow.internal" \
  "$(received signal MetricData.member.1.MetricName) $(received signal MetricData.member.1.Value) $(received signal MetricData.member.1.Dimensions.member.1.Value)"
expect "it sends no email" no "$(yes_if [ -e "$place/received/alert.body" ])"

# The address of the test has a different port, and a certificate that only Caddy knows.
mkdir "$place/curl"
printf 'insecure\nconnect-to = "search.primrow.internal:443:127.0.0.1:%s"\n' "$(docker compose port caddy 443 | sed 's/.*://')" >"$place/curl/.curlrc"
answers() { rm -f "$place/received/signal.body"; CURL_HOME="$place/curl" scripts/server.sh answers 2>&1; }
expect "the server asks its own address, and is silent" "" "$(answers)"
expect "AWS learns that it answers" "Answers 1 search.primrow.internal" \
  "$(received signal MetricData.member.1.MetricName) $(received signal MetricData.member.1.Value) $(received signal MetricData.member.1.Dimensions.member.1.Value)"
docker compose stop --timeout 5 opensearch 2>/dev/null
expect "without the search engine, the check is an error" no "$(yes_if answers)"
expect "it then sends no signal, so the owner gets an alert" no "$(yes_if [ -e "$place/received/signal.body" ])"
docker compose stop --timeout 5 caddy 2>/dev/null
expect "without Caddy, the check is an error too" no "$(yes_if answers)"
docker compose up --detach --wait 2>/dev/null

pass_time 5
touch "$place/received/broken"
expect "an email that AWS refuses is an error" no "$(yes_if check)"
expect "the owner then gets an alert, because no signal comes" no "$(yes_if [ -e "$place/received/signal.body" ])"
rm "$place/received/broken"
shown="$(check)"
expect "the next check sends the email again" "arn:aws:sns:eu-west-2:123456789012:primrow-store" "$(received alert TopicArn)"
expect "the email tells which store has which problem" yes \
  "$(yes_if grep -E "^Store $store has a problem. The import failed \(bulk_access_denied\)" <<<"$(received alert Message)")"
expect "the request has a signature" yes "$(yes_if grep -q '^AWS4-HMAC-SHA256 Credential=AKIATEST/' "$place/received/alert.head")"
expect "no name of a shop goes to AWS or into the log" no \
  "$(yes_if grep -i private-name "$place/received/alert.body" "$place/received/signal.body" .git/primrow-stores - <<<"$shown")"
pass_time 5
expect "the same problem gives no second message" "" "$(check)"
expect "and no second email" no "$(yes_if [ -e "$place/received/alert.body" ])"

sql "update shopify_import set state = '{\"step\": \"done\"}', compared_at = now()"
expect "the end of a problem gives no message for some minutes" "" "$(check)"
pass_time 10
check >/dev/null
expect "then the owner knows that the store is good again" "Store $store is good again." "$(received alert Message | head -n 1)"
expect "the command then has no problem" yes "$(yes_if scripts/server.sh stores)"

# SNS refuses each email for 30 minutes, for example because the topic is wrong, but CloudWatch operates.
# Meanwhile the first store has late work and the second one a failed import, and then the first one is
# good again.
late=11111111-2222-4333-8444-666666666666
sql "insert into store values ('$late', 'en');
  insert into shopify_shop values ('private-late.myshopify.com', '$late');
  insert into shopify_installation values ('private-late.myshopify.com', 'app', '', now(), '{}', now(), now(), now());
  insert into shopify_import (shop, client_id, run_id, started_at, attempts, state, next_import_at, compared_at)
    values ('private-late.myshopify.com', 'app', gen_random_uuid(), now(), 0, '{\"step\": \"done\"}', now() + interval '1 day',
      now() - interval '1 hour')"
for _ in $(seq 30); do grep -q "$late.* ready$" <<<"$(scripts/server.sh stores)" && break; sleep 1; done
mail() { [ ! -e "$place/received/emails" ] || node -e '
  const emails = require("node:fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse);
  console.log(emails.join("\n"));' "$place/received/emails"; }
rm -f "$place/received/emails"
touch "$place/received/broken-alert"
results="" signals=0
for minute in 0 5 10 15 20 25 30; do
  if [ "$minute" = 10 ]; then sql "update shopify_import set state = '{\"step\": \"failed\", \"reason\": \"unusable_file\"}' where shop like 'private-name%'"; fi
  if [ "$minute" = 15 ]; then sql "update shopify_import set compared_at = now() where shop like 'private-late%'"; fi
  check >/dev/null && results="$results 0" || results="$results 1"
  if [ -e "$place/received/signal.body" ]; then signals=$((signals + 1)); fi
  pass_time 5
done
expect "each check fails from the first email that AWS refuses" " 0 1 1 1 1 1 1" "$results"
expect "it sends no signal in this time, so the owner gets an alert" 1 "$signals"
expect "no email arrived" "" "$(mail)"
rm "$place/received/broken-alert"
expect "the first check after that is good" yes "$(yes_if check)"
expect "it sends the signal again" 1 "$(received signal MetricData.member.1.Value)"
expect "all news of this time arrives one time, in its order" \
  "Store $late has a problem|Store $store has a problem|Store $late is good again|" \
  "$(mail | grep -oE "^Store [^ ]+ (has a problem|is good again)" | tr '\n' '|')"
rm "$place/received/emails"
check >/dev/null
expect "it does not arrive a second time" "" "$(mail)"

# The news of a very long time. One email is too small for it.
seq 4000 | sed "s/.*/Line & $(printf 'x%.0s' {1..100})/" >"$place/news"
cp "$place/news" .git/primrow-stores.outbox
expect "a check can send very much news" yes "$(yes_if check)"
expect "each line arrives" yes "$(yes_if cmp "$place/news" - <<<"$(mail | grep '^Line ')")"

docker compose stop --timeout 5 server 2>/dev/null
scripts/server.sh stores >/dev/null 2>&1 && code=0 || code=$?
expect "the command tells a monitor that nobody knows the state" 2 "$code"
expect "a check without the server is an error" no "$(yes_if check)"
expect "it sends no signal, so the owner gets an alert" no "$(yes_if [ -e "$place/received/signal.body" ])"
docker compose up --detach --wait 2>/dev/null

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

# infra/store/add-app.sh sends the app of a merchant through AWS.
webhooks() { ask /shopify/webhooks '%{http_code}' --request POST; }
expect "without an app, Primrow has no address for Shopify" 404 "$(webhooks)"
printf 'RELEASES_URL=%s/\nRELEASES_NAME=primrow-store\n' "$aws" >>.env
expect "no app waits, and the server is silent" "" "$(scripts/server.sh app 2>&1)"
printf %s client-1:secret-of-app >"$place/received/app"
shown="$(scripts/server.sh app 2>&1)"
expect "Primrow starts with the app, and refuses a message without the signature of Shopify" 401 "$(webhooks)"
expect "AWS does not keep the secret" no "$(yes_if [ -e "$place/received/app" ])"
expect "the log does not have it" no "$(yes_if grep -q secret-of-app <<<"$shown")"
expect "only the owner can read the settings then" 600 "$(stat -c %a .env 2>/dev/null || stat -f %Lp .env)"
printf %s client-2:other-secret >"$place/received/app"
scripts/server.sh app >/dev/null 2>&1
expect "a second merchant takes nothing away from the first one" client-1:secret-of-app,client-2:other-secret "$(in_server SHOPIFY_APPS)"

# The computer stops after Docker Compose removed the old container.
printf %s client-3:third-secret >"$place/received/app"
set -m
scripts/server.sh app >/dev/null 2>&1 &
start=$!
set +m
old_container="$(docker compose ps --quiet server)"
for _ in $(seq 600); do [ "$(docker compose ps --quiet server)" = "$old_container" ] || break; sleep 0.05; done
kill -KILL -- "-$start"
wait "$start" 2>/dev/null || true
expect "the start stopped in the middle" yes "$(yes_if [ -e .env.old ])"
rm "$place/received/app"
scripts/server.sh app >/dev/null 2>&1
expect "the next minute brings Primrow back" 401 "$(webhooks)"
expect "it has the apps from before" client-1:secret-of-app,client-2:other-secret "$(in_server SHOPIFY_APPS)"
expect "no file keeps the other secret" no "$(yes_if grep -rqs third-secret .env .env.old .env.new)"

before="$(cat .env)"
PRIMROW_DOMAIN=other.internal infra/store/start.sh >/dev/null 2>&1
expect "a second start keeps the settings and the keys" "$before" "$(cat .env)"
