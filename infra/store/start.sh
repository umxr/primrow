#!/usr/bin/env bash
# Starts Primrow and Caddy on one server, for example: PRIMROW_DOMAIN=search.example.com
# infra/store/start.sh. A second start keeps the settings. See infra/store/README.md.
set -euo pipefail
cd "$(dirname "$0")/../.."

if [ ! -e .env ]; then
  # The same domains as infra/modules/store/variables.tf.
  [[ "${PRIMROW_DOMAIN:-}" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || {
    echo "Set PRIMROW_DOMAIN to a domain in small letters, such as search.example.com" >&2
    exit 1
  }
  password="$(openssl rand -hex 24)"
  # The next start accepts each file with the name .env, so only a complete one gets this name.
  (umask 077 && cat >.env.new <<EOT
# Each docker compose command in this folder uses these files.
COMPOSE_FILE=compose.yaml:infra/store/compose.yaml
PRIMROW_DOMAIN=$PRIMROW_DOMAIN
PUBLIC_URL=https://$PRIMROW_DOMAIN
TRUSTED_PROXIES=1
OPENSEARCH_HEAP=1g
# For each store. The usual number is for a larger disk. See infra/store/README.md.
MAX_EVENTS_PER_DAY=20000
# For all stores together. The oldest events go first, and the reports lose nothing.
MAX_KEPT_EVENTS=5000000
POSTGRES_PASSWORD=$password
COPIES_URL=${COPIES_URL:-}
COPIES_KEY=${COPIES_KEY:-}
METRICS_URL=${METRICS_URL:-}
ALERTS_URL=${ALERTS_URL:-}
ALERTS_TOPIC=${ALERTS_TOPIC:-}
RELEASES_URL=${RELEASES_URL:-}
RELEASES_NAME=${RELEASES_NAME:-}
EOT
  )
  mv .env.new .env
fi
# Docker Compose uses the domain of this shell before the one in the file.
unset PRIMROW_DOMAIN
# Docker Hub and npm can be away for a moment, and nobody looks at the first start of a new server.
for _ in 1 2 3; do
  docker compose up --build --detach --wait && exit
  sleep 20
done
echo "Primrow did not start. The cause is above." >&2
exit 1
