#!/usr/bin/env bash
# Uses server.sh in a clone, as the owner of a server does, and removes everything. The two parts run at
# the same time, each with its own server: scripts/server-test.sh [data | update]
set -euo pipefail
cd "$(dirname "$0")/.."

part="${1:-}"
if [ -z "$part" ]; then
  logs="$(mktemp -d)"
  "$0" data >"$logs/data" 2>&1 & data=$!
  "$0" update >"$logs/update" 2>&1 & update=$!
  code=0
  wait "$data" || code=1
  wait "$update" || code=1
  cat "$logs/data" "$logs/update"
  rm -r "$logs"
  exit "$code"
fi

place="$(mktemp -d)"
project="primrow-server-test-$part-$$"
export COMPOSE_PROJECT_NAME="$project" PRIMROW_PORT=0 PRIMROW_COPIES="$place/copies"
export SHOPIFY_APPS=app:secret ENCRYPTION_KEY
ENCRYPTION_KEY="$(openssl rand -base64 32)"
mkdir "$place/origin" "$place/bin"
git ls-files -z --cached --others --exclude-standard | tar --null -cf - -T - | tar -xf - -C "$place/origin"
cleanup() {
  code=$?
  cd "$place/server" 2>/dev/null || cd "$place/origin"
  if [ -n "${aws:-}" ]; then kill "$aws" 2>/dev/null || true; fi
  if [ "$code" -ne 0 ]; then
    docker compose logs --tail 40 || true
    cat "$place/interrupted" 2>/dev/null || true
    echo "${shown:-}"
  fi
  docker compose down --volumes --remove-orphans --timeout 5 >/dev/null 2>&1 || true
  docker rmi "$project-server" "$project-server:before" "$project-extra" "$project-extra:before" "$project-seed" >/dev/null 2>&1 || true
  chmod -R u+rwx "$place" || true
  cd / && rm -rf "$place"
  exit "$code"
}
trap cleanup EXIT
expect() {
  if [ "$2" != "$3" ]; then echo "FAILED: $1 (expected $2, got $3)"; exit 1; fi
  echo "ok: $1"
}
yes_if() { "$@" >/dev/null 2>&1 && echo yes || echo no; }

# A new version on GitHub.
origin() { git -C "$place/origin" -c user.name=test -c user.email=test@example.com "$@"; }
publish() { origin add --all && origin commit --quiet --message "$1" && origin rev-parse HEAD; }
edit() { sed -i.old "$1" "$place/origin/$2" && rm "$place/origin/$2.old"; }
origin init --quiet --initial-branch main
first="$(publish first)"
git clone --quiet "$place/origin" "$place/server"
cd "$place/server"
version() { git rev-parse HEAD; }

docker compose up --build --detach --wait --wait-timeout 180
docker build -q -f apps/demo/Dockerfile -t "$project-seed" . >/dev/null
key="$(docker run --rm --network "${project}_default" \
  -e DATABASE_URL=postgres://primrow:primrow@postgres:5432/primrow \
  "$project-seed" node apps/demo/seed.ts | sed -n 's/^VITE_PRIMROW_KEY=//p')"

sql() { docker compose exec -T postgres psql -U primrow -qAt -v ON_ERROR_STOP=1 -c "$1"; }
search() {
  curl -s --max-time 10 "http://$(docker compose port server 3000)/v1/search?q=coffee&locale=en&country=GB&key=$key"
}
# A new index needs some seconds.
products() {
  for _ in $(seq 60); do
    found="$(search | grep -oE '"id":"[^"]+"' | tr '\n' ' ' || true)"
    if [ -n "$found" ]; then break; fi
    sleep 1
  done
  echo "$found"
}
# All rows of the store. The server itself writes into the other tables while it operates, and it counts
# the searches of this test in store_usage.
data() {
  docker compose exec -T postgres pg_dump -U primrow --data-only --inserts --restrict-key=test \
    --table='store*' --exclude-table=store_usage --table=market --table='product_p*' --table=product --table='variant*' \
    --table='collection*' --table=api_key --table=rule_version --table=migration primrow | sort | cksum
}
# Stops a service, and waits until the list of Docker tells it too. Before Docker 28.3, this list can be
# late, and "docker compose up" then does not start the service again.
halt() {
  local running
  docker compose stop --timeout 5 "$1" 2>/dev/null
  for _ in $(seq 20); do
    if running="$(docker compose ps --services --status running)" && ! grep -x "$1" <<<"$running" >/dev/null; then
      return
    fi
    sleep 0.5
  done
  echo "Docker still lists $1 after its stop"
}
started() { docker inspect -f '{{.State.StartedAt}}' "$(docker compose ps -q server)"; }
copies() { find "$PRIMROW_COPIES" -maxdepth 1 -name '*.dump' | sort; }
count() { wc -l | tr -d ' '; }
databases() { sql "select string_agg(datname, ' ' order by datname) from pg_database where datname like 'primrow%'"; }

# In this data, the first merchant removed the app 7 days and 1 hour ago, and the second one has the app. Each of them
# possibly removed the app after that, and came back.
leaver=00000000-0000-4000-8000-000000000001
user=00000000-0000-4000-8000-000000000002
add_merchants() {
  sql "insert into store (id, default_locale) values ('$leaver', 'en'), ('$user', 'en');
    insert into shopify_shop values ('leaver.myshopify.com', '$leaver'), ('user.myshopify.com', '$user');
    insert into shopify_installation
      (shop, client_id, tokens, access_expires_at, scopes, scopes_at, confirmed_at, opened_at, removed_at)
    values
      ('leaver.myshopify.com', 'app', null, null, '{}', now(), now() - interval '10 days', null, now() - interval '7 days 1 hour'),
      ('user.myshopify.com', 'app', '\\x00', now(), '{}', now(), now() - interval '4 days', now() - interval '4 days', null);
    insert into shopify_import (shop, client_id, run_id, started_at, attempts, state)
    select domain, 'app', gen_random_uuid(), now(), 0, '{\"step\": \"done\"}'
    from shopify_shop where domain in ('leaver.myshopify.com', 'user.myshopify.com')"
}
webhook() { # shop, topic, age
  local at body sign
  at="$(sql "select to_char(now() at time zone 'utc' - interval '$3', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')")"
  body="{\"shop_domain\":\"$1.myshopify.com\",\"myshopify_domain\":\"$1.myshopify.com\"}"
  sign="$(printf %s "$body" | openssl dgst -sha256 -hmac secret -binary | base64)"
  curl -s -o /dev/null -w '%{http_code}' --data "$body" -H 'content-type: application/json' \
    -H "x-shopify-shop-domain: $1.myshopify.com" -H "x-shopify-topic: $2" -H "x-shopify-triggered-at: $at" \
    -H "x-shopify-hmac-sha256: $sign" "http://$(docker compose port server 3000)/shopify/webhooks"
}
# The operator reads this about the first merchant.
state_of_leaver() { { scripts/server.sh stores || true; } | sed -nE "s/^([a-z]+) +$leaver +[^ ]+ +([a-z]+ [a-z]+) .*/\1: \2/p"; }
# The messages about an uninstall one hour ago. The second one comes 48 hours after the uninstall, but
# the server uses only its time, so it can come now.
old_messages() {
  for shop in leaver user; do
    echo "$(webhook $shop app/uninstalled '1 hour') $(webhook $shop shop/redact '-47 hours')"
  done | sort -u
}
# 7 days pass, and the server starts again. This waits until it tells what it does with these stores, and
# gives the shops that still have data.
after_a_week() {
  sql "update shopify_installation set confirmed_at = confirmed_at - interval '7 days',
    opened_at = opened_at - interval '7 days', removed_at = removed_at - interval '7 days'"
  docker compose restart server 2>/dev/null
  for id in "$@"; do
    for _ in $(seq 60); do
      if docker compose logs --since "$(started)" server | grep -E "$id (has no access|is deleted, 7)" >/dev/null; then break; fi
      sleep 1
    done
  done
  sql "select string_agg(split_part(domain, '.', 1), ' ' order by domain) from shopify_shop"
}

# The root of a disk has a folder that only the system can read.
mkdir -p "$PRIMROW_COPIES/lost+found"
chmod 000 "$PRIMROW_COPIES/lost+found"

products_before="$(products)"
expect "the store has products" yes "$(yes_if [ -n "$products_before" ])"
data_before="$(data)"

if [ "$part" = data ]; then
  expect "the operator sees that the store is good" "good" "$(scripts/server.sh stores | sed -n 2p | cut -d' ' -f1)"
  expect "a check needs no AWS, and is silent without a problem" "" "$(scripts/server.sh watch 2>&1)"
  store="$(sql "select id from store")"
  scripts/server.sh stop-store "$store"
  # The server reads the state of a store again after 5 seconds.
  for _ in $(seq 20); do if [ -z "$(search | grep -o '"id"' || true)" ]; then break; fi; sleep 1; done
  expect "the operator can stop Primrow for one store" "stopped Primrow for this store" \
    "$(search | grep -o "stopped Primrow for this store" || true)"
  expect "nobody forgets this store" "problem" "$({ scripts/server.sh stores || true; } | sed -n 2p | cut -d' ' -f1)"
  scripts/server.sh start-store "$store"
  expect "the operator can start Primrow for this store again" "$products_before" "$(products)"
  expect "an ID that is wrong is an error" no "$(yes_if scripts/server.sh stop-store "$leaver")"
  expect "a server that does not run is a different error" 2 \
    "$(COMPOSE_PROJECT_NAME=none scripts/server.sh stop-store "$store" >/dev/null 2>&1 || echo $?)"
  scripts/server.sh set-plan "$store" "Small shop" 2000 10000
  expect "the operator sees the plan of the store" "Small shop" "$(scripts/server.sh stores | grep -o "Small shop" || true)"
  expect "a store with a plan is good" "good" "$(scripts/server.sh stores | sed -n 2p | cut -d' ' -f1)"
  scripts/server.sh remove-plan "$store"
  expect "the operator can remove the plan" "" "$(scripts/server.sh stores | grep -o "PLAN" || true)"
  add_merchants
  expect "an uninstall is no problem" "good: app removed" "$(state_of_leaver)"
  data_before="$(data)"
  scripts/server.sh copy
  copy="$(copies)"
  expect "one command makes one copy" 1 "$(copies | count)"
  expect "only the owner can read the copy" 600 "$(stat -c %a "$copy" 2>/dev/null || stat -f %Lp "$copy")"

  # This Docker loses the end of the copy, but reports no error.
  real="$(command -v docker)"
  printf '#!/bin/sh\ncase "$*" in *pg_dump*) %s "$@" | head -c 5000 ;; *) exec %s "$@" ;; esac\n' "$real" "$real" >"$place/bin/docker"
  chmod +x "$place/bin/docker"
  expect "a copy that is not complete is an error" no "$(PATH="$place/bin:$PATH" yes_if scripts/server.sh copy)"
  expect "a copy that is not complete leaves no file" "$copy" "$(find "$PRIMROW_COPIES" -type f 2>/dev/null)"
  halt postgres
  expect "a copy fails when the database does not answer" no "$(yes_if scripts/server.sh copy)"
  expect "it leaves no file" "$copy" "$(find "$PRIMROW_COPIES" -type f 2>/dev/null)"
  docker compose up --detach --wait 2>/dev/null

  # The index of one store is damaged. The engine finds no place for this index, so it is also red.
  docker compose exec -T opensearch curl -s -XPUT 'http://127.0.0.1:9200/damaged?wait_for_active_shards=0&timeout=1s' \
    -H 'content-type: application/json' -d '{"settings":{"index.routing.allocation.require._name":"none"}}' >/dev/null
  halt opensearch
  docker compose up --detach --wait --wait-timeout 60 2>/dev/null || true
  expect "one damaged index does not stop the search engine" healthy "$(docker compose ps opensearch --format '{{.Health}}')"
  expect "the other stores have their products" "$products_before" "$(products)"

  # Go back to the copy on the same server. The index also loses the products, because a server that is
  # lost for some days has an index that does not agree with the copy.
  sql "insert into product_change select store_id, id, nextval('product_revision') from product;
    delete from product; delete from api_key"
  indexed() { docker compose exec -T opensearch curl -s 'http://127.0.0.1:9200/primrow-*/_count' | cut -d, -f1; }
  for _ in $(seq 60); do if [ "$(indexed)" = '{"count":0' ]; then break; fi; sleep 1; done
  expect "the index lost the products" '{"count":0' "$(indexed)"
  expect "the store lost its data" yes "$(yes_if [ "$(data)" != "$data_before" ])"
  head -c "$(($(wc -c <"$copy") / 2))" "$copy" >"$place/damaged.dump"
  docker compose exec -T postgres pg_dump -U primrow --format=custom postgres >"$place/other.dump"
  # The clone already has the file, because a person used `git pull`. But the server still runs its old image.
  sql "insert into migration (name) values ('shopify/9999_next.sql')"
  touch packages/shopify/migrations/9999_next.sql
  git add packages/shopify/migrations/9999_next.sql
  docker compose exec -T postgres pg_dump -U primrow --format=custom primrow >"$place/newer.dump"
  sql "delete from migration where name = 'shopify/9999_next.sql'"
  before="$(started)" lost="$(data)"
  shown="$(scripts/server.sh restore "$place/newer.dump" 2>&1 || true)"
  expect "a copy of a newer version is refused" "It is from a newer version of Primrow" \
    "$(grep -o "It is from a newer version of Primrow" <<<"$shown")"
  git rm --quiet --force packages/shopify/migrations/9999_next.sql
  expect "a damaged copy is refused" no "$(yes_if scripts/server.sh restore "$place/damaged.dump")"
  expect "a missing copy is refused" no "$(yes_if scripts/server.sh restore "$place/none.dump")"
  expect "a copy of a different program is refused" no "$(yes_if scripts/server.sh restore "$place/other.dump")"
  expect "a refused copy changes nothing" "$before $lost primrow" "$(started) $(data) $(databases)"
  state="$(git rev-parse --git-path primrow-update)"
  version >"$state"
  expect "a restore does not run while an update is open" no "$(yes_if scripts/server.sh restore "$copy")"
  rm "$state"
  # In an emergency, the database can be stopped too, and there are a container of a person and half of an
  # earlier restore.
  docker compose run --no-deps --entrypoint true server 2>/dev/null
  sql "create database primrow_new"
  halt postgres
  scripts/server.sh restore "$copy"
  expect "the store has its data again" "$data_before" "$(data)"
  expect "the store finds the same products" "$products_before" "$(products)"
  expect "the server gets old messages after a restore" "200 200" "$(old_messages)"
  expect "they delete no store of the copy" "leaver user" "$(after_a_week $leaver $user)"
  expect "the operator must decide about a merchant who left before the copy" "problem: no access" "$(state_of_leaver)"
  expect "no second database stays" primrow "$(databases)"

  # Each restore also saves the data that it replaces.
  replaced="$(copies | tail -n 1)"
  expect "the replaced data is in a new copy" yes "$(yes_if [ "$replaced" != "$copy" ])"
  # A person looks at the database at the same time, and the folder for the copies is not usable.
  docker compose exec -T postgres psql -U primrow -c 'select pg_sleep(600)' >/dev/null 2>&1 &
  shown="$(PRIMROW_COPIES=/dev/null/none scripts/server.sh restore "$replaced" 2>&1)"
  expect "the replaced data can come back" "$lost" "$(data)"
  expect "data that is in no copy stays in PostgreSQL" "yes primrow primrow_replaced" \
    "$(yes_if grep -q "stays in PostgreSQL with the name primrow_replaced" <<<"$shown") $(databases)"
  before="$(started)"
  expect "the next restore does not delete it" no "$(yes_if scripts/server.sh restore "$copy")"
  expect "the next restore changes nothing" "$before primrow primrow_replaced" "$(started) $(databases)"

  # Go back to the copy on an empty server. The name of the copy is relative, as a person writes it.
  docker compose down --volumes --timeout 5 2>/dev/null
  docker compose up --detach --wait --wait-timeout 180 2>/dev/null
  expect "the new server is empty" 0 "$(sql "select count(*) from store")"
  (cd "$PRIMROW_COPIES" && "$place/server/scripts/server.sh" restore "$(basename "$copy")")
  expect "a new server has all data of the copy" "$data_before" "$(data)"
  expect "a new server finds the same products" "$products_before" "$(products)"

  # docs/self-hosting.md has these two commands: one for a merchant who really left, and one to stop it.
  remove_store() {
    command="$(grep -oE 'psql -U primrow -c "update [^"]* removed_at = now[^"]*' docs/self-hosting.md | head -n 1 | cut -d'"' -f2)"
    sql "${command/ID-OF-THE-STORE/$leaver}"
  }
  remove_store
  sql "update shopify_installation set opened_at = now() from shopify_shop where shop = domain and store_id = '$leaver'"
  expect "a merchant removes the app after the restore" 200 "$(webhook user app/uninstalled '0 hours')"
  expect "the regular check tells it at once" "Store $user has no app now (app removed)." \
    "$(scripts/server.sh watch 2>&1 | grep -oE "^Store $user [^.]+\.")"
  expect "the server deletes this store, and the operator can stop a deletion" leaver "$(after_a_week $leaver $user)"
  remove_store
  expect "the operator can delete the store of a merchant who really left" "" "$(after_a_week $leaver)"

  # Old copies, in a folder that has a second name.
  for day in $(seq 10 29); do touch "$PRIMROW_COPIES/2020-01-$day-030000.dump"; done
  touch "$PRIMROW_COPIES/before-the-sale.dump"
  ln -s "$PRIMROW_COPIES" "$place/link"
  PRIMROW_COPIES="$place/link" scripts/server.sh copy
  expect "the newest 14 copies stay" "14 yes" "$(copies | grep -c /20) $(yes_if [ -e "$copy" ])"
  expect "a file with a different name stays" yes "$(yes_if [ -e "$PRIMROW_COPIES/before-the-sale.dump" ])"
  for day in $(seq 10 29); do touch "$PRIMROW_COPIES/2099-01-$day-030000.dump"; done
  made="$(scripts/server.sh copy | sed -n 's/^Saved //p')"
  expect "a new copy stays when the clock was wrong" yes "$(yes_if [ -s "$made" ])"
  halt postgres
  expect "the next copy fails without PostgreSQL" no "$(yes_if scripts/server.sh copy)"
  expect "the last correct copy stays" yes "$(yes_if [ -s "$made" ])"
  exit
fi

# Update. The local branch main of the clone stays at the first version.
migrations="$place/origin/packages/core/migrations"
echo "create table new_in_second (id int);" >"$migrations/9001_second.sql"
# It also builds an image that the old version does not know.
edit "s/^volumes:/  extra:\\n    build: { dockerfile_inline: 'FROM node:24-slim' }\\n    command: sleep 1d\\n    init: true\\n\\nvolumes:/" compose.yaml
second="$(publish second)"
expect "the server has the first version" "$first" "$(version)"
# This Docker writes which services run while the script saves the data. It asks for each container,
# because the list of Docker can be late after a stop.
real="$(command -v docker)"
cat >"$place/bin/docker" <<EOT
#!/bin/sh
case "\$*" in *pg_dump*)
  $real inspect --format '{{.State.Running}} {{index .Config.Labels "com.docker.compose.service"}}' \
    \$($real compose ps --all --quiet) </dev/null | sed -n 's/^true //p' | sort >"$place/running" ;;
esac
exec $real "\$@"
EOT
chmod +x "$place/bin/docker"
# The tools of Shopify write into files of the clone.
echo "own change" >>README.md
echo "own file" >own.toml
git add own.toml
files() { git diff HEAD --stat | cat; }
files_before="$(files)"
# This update comes from GitHub, through a false AWS. tests/acceptance/store-release.test.ts has the other cases.
printf '#!/bin/sh\nif [ "$*" = "-u +%%H%%M" ]; then echo 1200; else exec %s "$@"; fi\n' "$(command -v date)" >"$place/bin/date"
chmod +x "$place/bin/date"
cat >"$place/aws.mjs" <<'JS'
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const [folder, Value] = process.argv.slice(2);
const server = createServer(async (request, response) => {
  const body = JSON.parse(Buffer.concat(await request.toArray()).toString());
  if (body.Value) appendFileSync(`${folder}/told`, `${body.Value}\n`);
  response.end(JSON.stringify(body.Value ? {} : { Parameter: { Value } }));
});
server.listen(0, "127.0.0.1", () => writeFileSync(`${folder}/aws-port`, String(server.address().port)));
JS
request="$second $(date +%s)"
node "$place/aws.mjs" "$place" "$request" &
aws=$!
for _ in $(seq 300); do [ -s "$place/aws-port" ] && break; kill -0 "$aws"; sleep 0.1; done
printf 'COPIES_KEY=test:test\nRELEASES_URL=http://127.0.0.1:%s/\nRELEASES_NAME=primrow-store\n' "$(cat "$place/aws-port")" >.env
PATH="$place/bin:$PATH" scripts/server.sh release
kill "$aws"
aws=""
rm .env
expect "GitHub learns that the server has the version" "$request started|$request done: The server has the new version.|" \
  "$(tr '\n' '|' <"$place/told")"
expect "an update gets the newest version" "$second" "$(version)"
expect "no merchant can change data after the copy" "postgres" "$(grep -E 'postgres|server' "$place/running")"
expect "the new version runs" 0 "$(sql "select count(*) from new_in_second")"
expect "an update keeps the products" "$products_before" "$(products)"
expect "no second database stays" primrow "$(databases)"
data_second="$(data)"

# The new version cannot start for reasons that Docker finds.
refuses() { # name, reason
  before="$(started)"
  shown="$(scripts/server.sh update "${3:-main}" 2>&1)" && failed=no || failed=yes
  expect "an update stops: $1" "yes $2" "$failed $(grep -oF "$2" <<<"$shown" | head -n 1)"
  expect "the old version continues without a stop" "$second $before" "$(version) $(started)"
}
echo "RUN false" >>"$place/origin/Dockerfile"
publish "bad build" >/dev/null
refuses "bad build" "Docker cannot build it."
origin checkout --quiet -b other "$second"
edit 's/postgres:18/postgres:19/' compose.yaml
publish "new database" >/dev/null
refuses "a different PostgreSQL" "It has a different PostgreSQL" other
# shellcheck disable=SC2016 # Docker Compose reads it.
edit 's/postgres:19/postgres:${NEW_SETTING:?}/' compose.yaml
publish "new setting" >/dev/null
refuses "a missing setting" "Docker Compose cannot read its settings." other
origin rm --quiet scripts/server.sh
publish "no script" >/dev/null
refuses "a version without this script" "is too old for this command" other
refuses "an unknown version" "The version 1234567 does not exist" 1234567
origin checkout --quiet main
expect "the two changes of the owner stay" "2 $files_before" "$(git diff HEAD --name-only | count) $(files)"
# The disk is full, so Git stops after the first files.
git_real="$(command -v git)"
printf '#!/bin/sh\ncase "$*" in "checkout --quiet --detach "*) echo half >compose.yaml; exit 1 ;; *) exec %s "$@" ;; esac\n' "$git_real" >"$place/bin/git"
chmod +x "$place/bin/git"
PATH="$place/bin:$PATH" refuses "Git cannot write all files" "This server keeps its version" "$second"
rm "$place/bin/git"
expect "all files are as before" "$files_before" "$(files)"

# The new version changes the data, gives the port of the server to a different service, and then does
# not start.
port="$(docker compose port server 3000)"
export PRIMROW_PORT="${port##*:}"
docker compose up --detach --wait 2>/dev/null
add_merchants
data_second="$(data)"
origin revert --no-edit HEAD >/dev/null
good="$(origin rev-parse HEAD)"
echo "delete from api_key;" >"$migrations/9002_third.sql"
edit 's/^const search = /process.exit(1);\n&/' apps/server/src/main.ts
# shellcheck disable=SC2016 # Docker Compose reads it.
edit 's/^.*{PRIMROW_PORT.*$/      - "127.0.0.1::3000"/; s/^    command: sleep 1d$/&\n    ports: ["127.0.0.1:${PRIMROW_PORT}:3000"]/' compose.yaml
expect "the bad version changes two services and stops" "2 1" \
  "$(origin diff HEAD compose.yaml | grep -c '^+ ') $(origin diff HEAD apps | grep -c '^+process.exit')"
publish "bad start" >/dev/null
# With this Docker, a merchant changes data while the new version starts.
cat >"$place/bin/docker" <<SH
#!/bin/sh
case "\$*" in
  *--wait-timeout*)
    $real "\$@"
    code=\$?
    [ -e "$place/changed" ] || $real compose exec -T postgres psql -qU primrow -c 'create table made_while_starting (id int)'
    touch "$place/changed"
    exit "\$code"
    ;;
esac
exec $real "\$@"
SH
for day in $(seq 10 29); do touch "$PRIMROW_COPIES/2020-01-$day-030000.dump"; done
expect "an update that does not start fails" no "$(PATH="$place/bin:$PATH" yes_if scripts/server.sh update)"
# Not `| grep -q`, which stops at the first match. The pipe then fails when PostgreSQL still writes.
expect "a change from the time of the start is in a copy" yes \
  "$(docker compose exec -T postgres pg_restore --list <"$(copies | tail -n 1)" | grep made_while_starting >/dev/null && echo yes || echo no)"
expect "a failed update deletes no older copy" 20 "$(copies | grep -c /2020)"
back() {
  expect "the server has its old version again" "$second" "$(version)"
  expect "the server has its old data again" "$data_second primrow" "$(data) $(databases)"
  expect "the old version finds the same products" "$products_before" "$(products)"
}
back
expect "the server gets old messages after the way back" "200 200" "$(old_messages)"
expect "they delete no store of the old data" "leaver user" "$(after_a_week $leaver $user)"

# The connection to the server closes while the new version waits after it changed the data.
edit 's/^process.exit(1);$/await new Promise(() => setInterval(() => {}, 1000));/' apps/server/src/main.ts
publish "never ready" >/dev/null
set -m
scripts/server.sh update >"$place/interrupted" 2>&1 &
interrupted=$!
set +m
for _ in $(seq 60); do if [ "$(sql "select count(*) from api_key" 2>/dev/null)" = 0 ]; then break; fi; sleep 1; done
expect "the new version changed the data" 0 "$(sql "select count(*) from api_key")"
if command -v flock >/dev/null; then
  shown="$(timeout 3 scripts/server.sh copy 2>&1 || true)"
  expect "a second command waits" "A different scripts/server.sh runs now. This one waits." "$shown"
fi
kill -KILL -- "-$interrupted"
wait "$interrupted" 2>/dev/null || true
origin reset --quiet --soft "$good" && origin checkout --quiet HEAD -- . && origin reset --quiet
rm -f "$migrations/9002_third.sql"
echo "create table new_in_fourth (id int);" >"$migrations/9003_fourth.sql"
fourth="$(publish fourth)"
# Docker Compose 5.5 sometimes reports a success when the time to wait ends. This one always does.
printf '#!/bin/sh\ncase "$*" in *"compose up"*) %s "$@" || true ;; *) exec %s "$@" ;; esac\n' "$real" "$real" >"$place/bin/docker"
before="$(data)"
shown="$(PATH="$place/bin:$PATH" PRIMROW_WAIT=5 scripts/server.sh update 2>&1)" && failed=no || failed=yes
expect "the next update does not select the data itself" "yes yes $before" \
  "$failed $(yes_if grep -q 'scripts/server.sh back' <<<"$shown") $(data)"
expect "a version that does not start cannot stay" no "$(PRIMROW_WAIT=5 yes_if scripts/server.sh keep)"
# The first way back stopped in the middle of the files, and a person deleted the images to get space.
git show "$second:apps/server/src/main.ts" >apps/server/src/main.ts
docker rmi "$project-server:before" >/dev/null
echo "late change" >>shopify.app.toml
shown="$(PRIMROW_COPIES=/dev/null/none scripts/server.sh back)"
late="$(sed -n 's/^The files of Primrow changed.* only in //p' <<<"$shown")"
expect "a change from the time of the update is not lost" yes "$(yes_if grep "late change" "$late")"
expect "all files are as before" "$files_before" "$(files)"
expect "the server has its old version again" "$second" "$(version)"
expect "the server has its old data again" "$data_second" "$(data)"
expect "the data from after the update is not lost" "primrow primrow_replaced" "$(databases)"
sql "drop database primrow_replaced"
scripts/server.sh update
expect "then it gets the good version" "$fourth" "$(version)"
expect "the changes of the owner stay" "$files_before" "$(files)"
expect "after a good update, the newest 14 copies stay" 14 "$(copies | count)"
expect "the data of the merchant is complete" 2 "$(sql "select count(*) from api_key")"
expect "the good version finds the same products" "$products_before" "$(products)"
expect "no second database stays" primrow "$(databases)"

expect "a merchant removes the app after the way back" 200 "$(webhook user app/uninstalled '0 hours')"
expect "the server deletes only this store" leaver "$(after_a_week $leaver $user)"

# The connection closed, but the new version started and merchants use it.
echo "$second" >"$(git rev-parse --git-path primrow-update)"
sql "create database primrow_before"
sql "update api_key set name = 'A new name'"
data_now="$(data)"
scripts/server.sh update main
expect "the version that started stays" "$fourth" "$(version)"
expect "the changes of the merchants stay" "$data_now primrow" "$(data) $(databases)"

# The way back stopped, and a person started the server by hand.
printf '%s\nback\n' "$second" >"$(git rev-parse --git-path primrow-update)"
sql "create database primrow_before"
expect "an update asks which data is correct" no "$(yes_if scripts/server.sh update)"
scripts/server.sh keep
expect "the present data stays" "$fourth $data_now primrow" "$(version) $(data) $(databases)"
expect "the way back is not possible without an update" no "$(yes_if scripts/server.sh back)"

# PostgreSQL does not answer, and the old version does not start.
state="$(git rev-parse --git-path primrow-update)"
version >"$state"
expect "a version that was not built cannot stay" no "$(yes_if scripts/server.sh keep)"
sql "create database primrow_before"
printf '#!/bin/sh\ncase "$*" in *pg_database*) exit 1 ;; *) exec %s "$@" ;; esac\n' "$real" >"$place/bin/docker"
expect "no answer about the databases is an error" no "$(PATH="$place/bin:$PATH" yes_if scripts/server.sh update)"
expect "the server then keeps its data" "$data_now primrow primrow_before" "$(data) $(databases)"
sql "drop database primrow_before"
printf '#!/bin/sh\ncase "$*" in *--wait-timeout*) exit 1 ;; *) exec %s "$@" ;; esac\n' "$real" >"$place/bin/docker"
expect "a way back without a start is an error" no "$(PATH="$place/bin:$PATH" yes_if scripts/server.sh back)"
expect "but the update has its end" no "$(yes_if [ -e "$state" ])"
