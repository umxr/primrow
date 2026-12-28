#!/usr/bin/env bash
# Keeps the data of a server that runs Primrow with Docker Compose. See docs/self-hosting.md.
#   scripts/server.sh copy               Save the database in ~/primrow-copies
#   scripts/server.sh restore <file>     Replace the database with a copy
#   scripts/server.sh update [version]   Save the database, and start the newest version of Primrow
set -euo pipefail

copies="${PRIMROW_COPIES:-$HOME/primrow-copies}"
KEPT=14
# The migration of a large database needs some minutes.
WAIT=600

stop() {
  echo "$1" >&2
  exit 1
}
database() { docker compose exec -T postgres "$@"; }
is_good() { database pg_restore --file=/dev/null <"$1"; }
start() { docker compose up --detach --wait --wait-timeout "$WAIT" "$@"; }

# Writes the name of the new copy into $copy. `update` asks for its result, and Bash then does not stop
# at an error in here, so each command tells its own.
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
  find "$copies" -name '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9].dump' |
    sort -r | tail -n "+$((KEPT + 1))" | while read -r old; do rm "$old"; done
}

restore() {
  # The old database stays until the new one is complete.
  database dropdb -U primrow --if-exists primrow_new
  database createdb -U primrow primrow_new
  database pg_restore -U primrow --dbname=primrow_new --exit-on-error <"$1"
  docker compose stop server opensearch
  database dropdb -U primrow --force primrow
  database psql -U primrow -d postgres -qc 'alter database primrow_new rename to primrow'
  # The indexes can have products that are newer than the copy. The server makes them again.
  docker compose run --rm --no-deps -T --entrypoint sh opensearch -c 'rm -rf /usr/share/opensearch/data/*' </dev/null
}

update() {
  local new old postgres images image
  git fetch --quiet origin
  new="$(git rev-parse --verify --quiet "${1:-origin/main}^{commit}")" || stop "The version $1 does not exist"
  old="$(git rev-parse HEAD)"
  postgres="$(docker compose config --images postgres)"
  # The images that this version builds. The others have a version after a colon.
  images="$(docker compose config --images | grep -v :)"
  echo "Update from $old to $new"

  back() {
    git checkout --quiet --detach "$old"
    for image in $images; do docker tag "$image:before" "$image"; done
    echo "The version $new does not operate. This server keeps $old." >&2
  }
  for image in $images; do docker tag "$image" "$image:before"; done
  git checkout --quiet --detach "$new"
  if [ "$(docker compose config --images postgres)" != "$postgres" ]; then
    back
    stop "It has a different PostgreSQL, which cannot read the present files."
  fi
  # The old version answers until the new one is complete.
  if ! docker compose build; then
    back
    exit 1
  fi
  # No change of a merchant must come between the copy and the new version.
  docker compose stop server
  copy=""
  if save && start; then
    echo "This server has the version $new"
    return
  fi
  docker compose logs --tail 40 server >&2
  back
  if [ -n "$copy" ]; then
    docker compose up --detach --wait --no-build postgres
    restore "$copy"
  fi
  start --no-build
  exit 1
}

# Bash reads this block before it starts, because an update replaces this file.
main() {
  case "${1:-} $#" in
    "copy 1") cd "$(dirname "$0")/.." && save ;;
    "restore 2")
      [ -r "$2" ] || stop "The file $2 does not exist"
      file="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
      cd "$(dirname "$0")/.."
      is_good "$file" || stop "The copy $2 is damaged"
      restore "$file"
      start
      ;;
    "update 1" | "update 2") cd "$(dirname "$0")/.." && update "${2:-}" ;;
    *) sed -n '3,5p' "$0"; exit 2 ;;
  esac
  exit
}
main "$@"
