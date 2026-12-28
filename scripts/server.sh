#!/usr/bin/env bash
# Keeps the data of a server that runs Primrow with Docker Compose. See docs/self-hosting.md.
#   scripts/server.sh copy               Save the database in ~/primrow-copies
#   scripts/server.sh restore <file>     Replace the database with a copy
#   scripts/server.sh update [version]   Save the database, and start the newest version of Primrow
set -euo pipefail

copies="${PRIMROW_COPIES:-$HOME/primrow-copies}"
KEPT=14
# The migration of a large database needs some minutes.
WAIT="${PRIMROW_WAIT:-600}"

stop() {
  echo "$1" >&2
  exit 1
}
database() { docker compose exec -T postgres "$@"; }
sql() { database psql -U primrow -d postgres -qAtc "$1"; }
exists() { [ "$(sql "select count(*) from pg_database where datname = '$1'")" = 1 ]; }
remove() { database dropdb -U primrow --if-exists --force "$1" 2>/dev/null; }
is_good() { database pg_restore --file=/dev/null <"$1"; }
start_database() { docker compose up --detach --wait --no-build postgres; }
# When the time ends, Docker Compose 5.5 sometimes reports a success. So this examines each container.
start() {
  docker compose up --detach --wait --wait-timeout "$WAIT" "$@" &&
    ! docker compose ps --all --format '{{.State}} {{.Health}}' | grep -vE '^running (healthy)?$'
}

# The database $1 gets the name primrow, and the present one gets the name $2. Both or none of them
# change. The indexes can have newer products than the database, so the server must make them again.
replace_database() {
  remove "$2"
  docker compose stop server opensearch
  docker compose run --rm --no-deps -T --entrypoint sh opensearch -c 'rm -rf /usr/share/opensearch/data/*' </dev/null
  sql "alter database primrow rename to $2; alter database $1 rename to primrow"
}

# Writes the name of the new copy into $copy. The other commands ask for its result, and Bash then does
# not stop at an error in here, so each command tells its own.
save() {
  local new old
  new="$copies/$(date +%F-%H%M%S).dump"
  # Only a complete copy gets its last name.
  if ! (umask 077 && mkdir -p "$copies" && database pg_dump -U primrow --format=custom primrow >"$new.part") ||
    ! is_good "$new.part" || ! mv "$new.part" "$new"; then
    rm -f "$new.part"
    echo "The database is not saved" >&2
    return 1
  fi
  copy="$new"
  echo "Saved $copy"
  # The names have the date, so their order is the order of the time.
  printf '%s\n' "$copies"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9].dump |
    sort -r | tail -n "+$((KEPT + 1))" |
    while read -r old; do [ "$old" = "$copy" ] || rm -f "$old" || true; done
}

restore() {
  start_database
  is_good "$1" || stop "The copy $1 is damaged. This server did not change."
  remove primrow_new
  database createdb -U primrow primrow_new
  if ! database pg_restore -U primrow --dbname=primrow_new --exit-on-error <"$1" ||
    ! database psql -U primrow -d primrow_new -qc 'select from migration limit 0'; then
    remove primrow_new
    stop "The copy $1 is not a complete copy of Primrow. This server did not change."
  fi
  docker compose stop server
  copy=""
  save || echo "The present database stays in PostgreSQL with the name primrow_replaced" >&2
  replace_database primrow_new primrow_replaced
  if [ -n "$copy" ]; then remove primrow_replaced; fi
  # An update that did not end must not bring its old data over this copy.
  remove primrow_before
  start
  echo "This server has the data of $1"
}

# While an update runs, $state has the version from before. As soon as the new version can change the
# data, the database primrow_before has the data from before.
old_code() {
  git checkout --quiet --detach "$old"
  for image in $(built); do docker tag "$image:before" "$image"; done
}
# The images that a version builds. The others have a version after a colon.
built() { docker compose config --images | grep -v :; }

go_back() {
  # A new service can have the port of an old one. The settings of the new version can be wrong.
  docker compose rm --stop --force || true
  old_code
  start_database
  if exists primrow_before; then
    replace_database primrow_before primrow_failed
    remove primrow_failed
  fi
  start --no-build
  rm "$state"
  echo "This server has the version $old and its data from before the update"
}

finish_last_update() {
  old="$(cat "$state")"
  echo "The last update did not end"
  start_database
  if exists primrow_before; then
    # Merchants used the new version if it started. Then their changes must stay.
    if [ "$(git rev-parse HEAD)" != "$old" ] && start --no-build; then
      complete
      return
    fi
    save || true
  fi
  go_back
}

complete() {
  rm "$state"
  remove primrow_before
  echo "This server has the version $(git rev-parse HEAD)"
}

update() {
  local new image postgres
  state="$(git rev-parse --git-path primrow-update)"
  # shellcheck disable=SC2154 # The trap sets it.
  trap 'code=$?; if [ "$code" -ne 0 ] && [ -e "$state" ]; then
    echo "The way back did not end. Correct the cause above, and run the command again. ${copy:+The data is also in $copy}" >&2
  fi' EXIT
  copy=""
  if [ -e "$state" ]; then finish_last_update; fi

  git fetch --quiet origin
  # The branch main of this clone stays at an old version.
  new="$(git rev-parse --verify --quiet "origin/$1^{commit}" || git rev-parse --verify --quiet "$1^{commit}")" ||
    stop "The version $1 does not exist"
  git cat-file -e "$new:scripts/server.sh" 2>/dev/null || stop "The version $1 is too old for this command"
  old="$(git rev-parse HEAD)"
  postgres="$(docker compose config --images postgres)"
  start_database
  remove primrow_before
  for image in $(built); do docker tag "$image" "$image:before"; done

  echo "Update from $old to $new"
  echo "$old" >"$state"
  if ! git checkout --quiet --detach "$new"; then
    rm "$state"
    stop "This server keeps its version"
  fi
  # The old version answers until the new one is complete.
  local reason=""
  if ! image="$(docker compose config --images postgres)"; then
    reason="Docker Compose cannot read its settings."
  elif [ "$image" != "$postgres" ]; then
    reason="It has a different PostgreSQL, which cannot read the present files."
  elif ! docker compose build; then
    reason="Docker cannot build it."
  fi
  if [ -n "$reason" ]; then
    old_code
    rm "$state"
    stop "The version $new does not operate. $reason This server keeps $old."
  fi

  # No change of a merchant must come between the copy and the new version.
  docker compose stop server
  if save && database createdb -U primrow --template=primrow primrow_before; then
    if start; then
      complete
      return
    fi
    docker compose logs --tail 40 server >&2 || true
  fi
  echo "The version $new does not operate. This server goes back to $old." >&2
  go_back
  exit 1
}

# Two commands at the same time would use the same names. macOS has no flock.
one_at_a_time() {
  command -v flock >/dev/null || return 0
  exec 9>"$(git rev-parse --git-path primrow-lock)"
  flock --nonblock 9 && return
  echo "A different scripts/server.sh runs now. This one waits." >&2
  flock --timeout 1800 9 || stop "The different one did not end"
}

# Bash reads this block before it starts, because an update replaces this file.
main() {
  case "${1:-} $#" in
    "copy 1" | "update 1" | "update 2") ;;
    "restore 2")
      [ -f "$2" ] && [ -r "$2" ] || stop "The file $2 does not exist, or you cannot read it"
      file="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
      ;;
    *) sed -n '3,5p' "$0"; exit 2 ;;
  esac
  cd "$(dirname "$0")/.."
  one_at_a_time
  case "$1" in
    copy) save ;;
    restore) restore "$file" ;;
    update) update "${2:-main}" ;;
  esac
  exit
}
main "$@"
