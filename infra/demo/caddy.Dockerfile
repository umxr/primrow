# Caddy with the home page and the documentation. Build it from the root folder:
# docker build -f infra/demo/caddy.Dockerfile .
FROM node:24-slim AS build
RUN npm install --global pnpm@11.29.1
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/site/package.json apps/site/
RUN pnpm install --frozen-lockfile --filter @primrow/site
COPY assets assets
COPY docs docs
COPY apps/site apps/site
RUN pnpm --filter @primrow/site build

FROM caddy:2
COPY --from=build /app/apps/site/dist /srv/site
# In the image, so that the pages and their rules always change together.
COPY infra/demo/Caddyfile /etc/caddy/Caddyfile
RUN PRIMROW_DOMAIN=example.com caddy validate --config /etc/caddy/Caddyfile
