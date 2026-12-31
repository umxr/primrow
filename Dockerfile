FROM node:24-slim AS base
RUN npm install --global bun@1.4.5
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/server/package.json apps/server/
COPY apps/admin/package.json apps/admin/
COPY packages/core/package.json packages/core/
COPY packages/search/package.json packages/search/
COPY packages/shopify/package.json packages/shopify/

FROM base AS admin
RUN bun install --frozen-lockfile --filter @primrow/admin
COPY tsconfig.base.json ./
COPY assets/icon.svg assets/logo.svg assets/
COPY apps/admin apps/admin
RUN bun run --filter @primrow/admin build

FROM base AS packages
RUN bun install --frozen-lockfile --production --filter @primrow/server

# Bun only installs the packages, so the server does not contain it.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=packages /app ./
COPY packages/core packages/core
COPY packages/search packages/search
COPY packages/shopify packages/shopify
COPY apps/server apps/server
COPY --from=admin /app/apps/admin/dist admin
ENV ADMIN_DIR=/app/admin PORT=3000
USER node
EXPOSE 3000
CMD ["node", "apps/server/src/main.ts"]
