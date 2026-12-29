#!/usr/bin/env bash
# Starts Primrow, the demo and Caddy on one server, for example: PRIMROW_DOMAIN=example.com
# infra/demo/start.sh. A second start keeps the store and its keys. See infra/README.md.
set -euo pipefail
cd "$(dirname "$0")/../.."

stop() {
  echo "$1" >&2
  exit 1
}

# Docker Compose uses an empty domain of this shell, and not the domain in the file.
[ -n "${PRIMROW_DOMAIN:-}" ] || unset PRIMROW_DOMAIN
known=""
if [ -e .env ]; then known="$(sed -n 's/^PRIMROW_DOMAIN=//p' .env | tail -n 1 | tr -d "\"'")"; fi
if [ -e .env ] && [ -z "$known" ]; then
  stop "The file .env has no PRIMROW_DOMAIN. Add it, and set PUBLIC_URL to https://api.<your domain>."
fi
if [ -n "$known" ] && [ "${PRIMROW_DOMAIN:-$known}" != "$known" ]; then
  stop "This server has the domain $known. To change it, change PRIMROW_DOMAIN and PUBLIC_URL in .env, and the DNS records."
fi
# The same domains as infra/modules/server/variables.tf.
[[ "${PRIMROW_DOMAIN:-$known}" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] ||
  stop "Set PRIMROW_DOMAIN to a domain in small letters, such as example.com"

# Docker Compose reads this file. Only the user of the server may read the keys.
if [ ! -e .env ]; then
  password="$(openssl rand -hex 24)"
  # The next start accepts each file with the name .env, so only a complete one gets this name.
  (umask 077 && cat >.env.new <<EOF
PRIMROW_DOMAIN=$PRIMROW_DOMAIN
PUBLIC_URL=https://api.$PRIMROW_DOMAIN
TRUSTED_PROXIES=1
POSTGRES_PASSWORD=$password
EOF
  )
  mv .env.new .env
fi
# A person who set their own files, such as the test, keeps them.
export COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml:infra/demo/compose.yaml}"

# Before the containers start, because this build needs 1 GB and the server has only 2 GB.
docker compose build caddy
docker compose up --build --detach --wait server

# The pages contain the key of the store, so the store comes before the build of the pages.
docker compose build demo
DATABASE_URL="$(docker compose exec -T server printenv DATABASE_URL)"
export DATABASE_URL
# In a subshell, because Docker Compose uses an old key of this shell and not the new one in the file.
(
  set -a
  # shellcheck source=/dev/null
  . ./.env
  set +a
  docker compose run --rm --no-deps -T -e DATABASE_URL -e DEMO_STORE_ID -e VITE_PRIMROW_KEY \
    -e PRIMROW_SECRET_KEY demo node apps/demo/seed.ts </dev/null
) |
  # A second start gives the ID of the same store again. A file of a person can end without a new line.
  while read -r setting; do grep -qxF "$setting" .env || printf '\n%s\n' "$setting" >>.env; done

# The pages now get the key. On a new server, the first visitor comes only after Caddy starts, so the
# first slow searches are not theirs. The site must also open when this step fails.
docker compose build demo
docker compose run --rm --no-deps -T demo node apps/demo/warm.ts http://server:3000 </dev/null ||
  echo "The searches before the start failed. The demo opens without them." >&2
docker compose up --build --detach --wait
