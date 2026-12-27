#!/usr/bin/env bash
# Starts Primrow, the demo and Caddy on one server, for example: DEMO_DOMAIN=demo.example.com
# infra/demo/start.sh. A second start keeps the store and its keys. See infra/README.md.
set -euo pipefail
cd "$(dirname "$0")/../.."

# Docker Compose reads this file. Only the user of the server may read the keys.
if [ ! -e .env ]; then
  # A failure after the file exists leaves a file that the next start accepts, so these come first.
  : "${DEMO_DOMAIN:?Set DEMO_DOMAIN, such as demo.example.com}"
  password="$(openssl rand -hex 24)"
  (umask 077 && cat >.env <<EOF
DEMO_DOMAIN=$DEMO_DOMAIN
PUBLIC_URL=https://search.$DEMO_DOMAIN
TRUSTED_PROXIES=1
POSTGRES_PASSWORD=$password
EOF
  )
fi
# A person who set their own files, such as the test, keeps them.
export COMPOSE_FILE="${COMPOSE_FILE:-compose.yaml:infra/demo/compose.yaml}"

docker compose up --build --detach --wait server

# The pages contain the key of the store, so the store comes before the build of the pages.
docker compose build demo
DATABASE_URL="$(docker compose exec -T server printenv DATABASE_URL)"
export DATABASE_URL
set -a
# shellcheck source=/dev/null
. ./.env
set +a
docker compose run --rm --no-deps -T -e DATABASE_URL -e DEMO_STORE_ID -e VITE_PRIMROW_KEY \
  -e PRIMROW_SECRET_KEY demo node apps/demo/seed.ts </dev/null |
  # A second start gives the ID of the same store again.
  while read -r setting; do grep -qxF "$setting" .env || echo "$setting" >>.env; done

docker compose up --build --detach --wait
