#!/usr/bin/env bash
# Starts Primrow, the demo and Caddy on one server, for example: DEMO_DOMAIN=demo.example.com
# infra/demo/start.sh. A second start keeps the store and its keys. See infra/README.md.
set -euo pipefail
cd "$(dirname "$0")/../.."

# Docker Compose reads this file. Only the user of the server may read the keys.
if [ ! -e .env ]; then
  if [[ ! "${DEMO_DOMAIN:-}" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]]; then
    echo "Set DEMO_DOMAIN to a domain in small letters, such as demo.example.com" >&2
    exit 1
  fi
  password="$(openssl rand -hex 24)"
  # The next start accepts each file with the name .env, so only a complete one gets this name.
  (umask 077 && cat >.env.new <<EOF
DEMO_DOMAIN=$DEMO_DOMAIN
PUBLIC_URL=https://search.$DEMO_DOMAIN
TRUSTED_PROXIES=1
POSTGRES_PASSWORD=$password
EOF
  )
  mv .env.new .env
elif [ -n "${DEMO_DOMAIN:-}" ] && ! grep -qxF "DEMO_DOMAIN=$DEMO_DOMAIN" .env; then
  echo "This server has a different domain in its file .env. To change it, remove the containers, their volumes and .env." >&2
  exit 1
fi
# A person who set their own files, such as the test, keeps them.
export COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml:infra/demo/compose.yaml}"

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
  # A second start gives the ID of the same store again.
  while read -r setting; do grep -qxF "$setting" .env || echo "$setting" >>.env; done

docker compose up --build --detach --wait
