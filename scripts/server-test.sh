#!/usr/bin/env bash
# Uses server.sh in a clone, as the owner of a server does, and removes everything. It fills a store,
# saves it, loses it, brings it back, and updates it to good and bad versions.
set -euo pipefail
cd "$(dirname "$0")/.."

place="$(mktemp -d)"
project="primrow-server-test-$$"
export COMPOSE_PROJECT_NAME="$project" PRIMROW_PORT=0 PRIMROW_COPIES="$place/copies"
mkdir "$place/origin"
git ls-files -z --cached --others --exclude-standard | tar --null -cf - -T - | tar -xf - -C "$place/origin"
cleanup() {
  code=$?
  cd "$place/server" 2>/dev/null || cd "$place/origin"
  if [ "$code" -ne 0 ]; then docker compose logs --tail 40 || true; fi
  docker compose down --volumes --remove-orphans --timeout 5 >/dev/null 2>&1 || true
  docker rmi "$project-server" "$project-server:before" "$project-extra" "$project-extra:before" "$project-seed" >/dev/null 2>&1 || true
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
# All rows of the store. The server itself writes into the other tables while it operates.
data() {
  docker compose exec -T postgres pg_dump -U primrow --data-only --inserts --restrict-key=test \
    --table='store*' --table=market --table='product_p*' --table=product --table='variant*' \
    --table='collection*' --table=api_key --table=rule_version --table=migration primrow | sort | cksum
}
started() { docker inspect -f '{{.State.StartedAt}}' "$(docker compose ps -q server)"; }
copies() { find "$PRIMROW_COPIES" -name '*.dump' | wc -l | tr -d ' '; }

products_before="$(products)"
expect "the store has products" yes "$(yes_if [ -n "$products_before" ])"
data_before="$(data)"

# Save.
scripts/server.sh copy
copy="$(find "$PRIMROW_COPIES" -name '*.dump')"
expect "one command makes one copy" 1 "$(copies)"
expect "only the owner can read the copy" 600 "$(stat -c %a "$copy" 2>/dev/null || stat -f %Lp "$copy")"
docker compose stop --timeout 5 postgres 2>/dev/null
expect "a copy fails when the database does not answer" no "$(yes_if scripts/server.sh copy)"
expect "a copy that failed leaves no file" "$copy" "$(find "$PRIMROW_COPIES" -type f)"
docker compose up --detach --wait 2>/dev/null

# Go back to the copy on the same server. The index also loses the products, because a server that is
# lost for some days has an index that does not agree with the copy.
sql "insert into product_change select store_id, id, nextval('product_revision') from product;
  delete from product; delete from api_key"
indexed() { docker compose exec -T opensearch curl -s 'http://127.0.0.1:9200/primrow-*/_count' | cut -d, -f1; }
for _ in $(seq 60); do if [ "$(indexed)" = '{"count":0' ]; then break; fi; sleep 1; done
expect "the index lost the products" '{"count":0' "$(indexed)"
expect "the store lost its data" yes "$(yes_if [ "$(data)" != "$data_before" ])"
damaged="$place/damaged.dump"
head -c "$(($(wc -c <"$copy") / 2))" "$copy" >"$damaged"
before="$(started)" lost="$(data)"
expect "a damaged copy is refused" no "$(yes_if scripts/server.sh restore "$damaged")"
expect "a missing copy is refused" no "$(yes_if scripts/server.sh restore "$place/none.dump")"
expect "a refused copy changes nothing" "$before $lost" "$(started) $(data)"
scripts/server.sh restore "$copy"
expect "the store has its data again" "$data_before" "$(data)"
expect "the store finds the same products" "$products_before" "$(products)"

# Go back to the copy on an empty server. The name of the copy is relative, as a person writes it.
docker compose down --volumes --timeout 5 2>/dev/null
docker compose up --detach --wait --wait-timeout 180 2>/dev/null
expect "the new server is empty" 0 "$(sql "select count(*) from store")"
(cd "$PRIMROW_COPIES" && "$place/server/scripts/server.sh" restore "$(basename "$copy")")
expect "a new server has all data of the copy" "$data_before" "$(data)"
expect "a new server finds the same products" "$products_before" "$(products)"

# Old copies.
for day in $(seq 10 29); do touch "$PRIMROW_COPIES/2020-01-$day-030000.dump"; done
touch "$PRIMROW_COPIES/before-the-sale.dump"
scripts/server.sh copy
expect "the newest 14 copies stay" "14 yes" \
  "$(find "$PRIMROW_COPIES" -name '20*.dump' | wc -l | tr -d ' ') $(yes_if [ -e "$copy" ])"
expect "a file with a different name stays" yes "$(yes_if [ -e "$PRIMROW_COPIES/before-the-sale.dump" ])"

# Update.
migrations="$place/origin/packages/core/migrations"
echo "create table new_in_second (id int);" >"$migrations/9001_second.sql"
# It also builds an image that the old version does not know.
sed -i.old "s/^volumes:/  extra:\\n    build: { dockerfile_inline: 'FROM node:24-slim' }\\n    command: sleep 1d\\n    init: true\\n\\nvolumes:/" \
  "$place/origin/compose.yaml" && rm "$place/origin/compose.yaml.old"
second="$(publish second)"
expect "the server has the first version" "$first" "$(version)"
scripts/server.sh update
expect "an update gets the newest version" "$second" "$(version)"
expect "the new version runs" 0 "$(sql "select count(*) from new_in_second")"
expect "an update keeps the products" "$products_before" "$(products)"
data_second="$(data)"

# The build fails.
echo "RUN false" >>"$place/origin/Dockerfile"
publish "bad build" >/dev/null
before="$(started)"
expect "an update that cannot be built fails" no "$(yes_if scripts/server.sh update)"
expect "the old version continues without a stop" "$second $before" "$(version) $(started)"

# The new version changes the data, and then does not start.
origin revert --no-edit HEAD >/dev/null
echo "delete from api_key;" >"$migrations/9002_third.sql"
main="$place/origin/apps/server/src/main.ts"
sed -i.old 's/^const search = /process.exit(1);\n&/' "$main" && rm "$main.old"
expect "the bad version stops after it changed the tables" 1 "$(grep -c '^process.exit' "$main")"
publish "bad start" >/dev/null
expect "an update that does not start fails" no "$(yes_if scripts/server.sh update)"
expect "the server has its old version again" "$second" "$(version)"
expect "the server has its old data again" "$data_second" "$(data)"
expect "the old version finds the same products" "$products_before" "$(products)"

# A different database, whose files the old version cannot read after a failure.
origin checkout --quiet "$second"
sed -i.old 's/postgres:18/postgres:19/' "$place/origin/compose.yaml" && rm "$place/origin/compose.yaml.old"
publish "new database" >/dev/null
origin branch new-database
before="$(started)"
expect "an update to a different PostgreSQL stops" no "$(yes_if scripts/server.sh update origin/new-database)"
expect "it stops before it changes something" "$second $before" "$(version) $(started)"

# A version that a person selects.
expect "a selected version is an older one" yes "$(yes_if [ "$first" != "$second" ])"
expect "an unknown version is refused" no "$(yes_if scripts/server.sh update 1234567)"
expect "an unknown version changes nothing" "$second $before" "$(version) $(started)"
