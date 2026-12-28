FROM node:24-slim AS base
RUN npm install --global pnpm@11.29.1
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/admin/package.json apps/admin/
COPY packages/core/package.json packages/core/
COPY packages/search/package.json packages/search/
COPY packages/shopify/package.json packages/shopify/

FROM base AS admin
RUN pnpm install --frozen-lockfile --filter @primrow/admin
COPY tsconfig.base.json ./
COPY assets/icon.svg assets/logo.svg assets/
COPY apps/admin apps/admin
RUN pnpm --filter @primrow/admin build

FROM base
ENV NODE_ENV=production
RUN pnpm install --frozen-lockfile --prod --filter @primrow/server...
COPY packages/core packages/core
COPY packages/search packages/search
COPY packages/shopify packages/shopify
COPY apps/server apps/server
COPY --from=admin /app/apps/admin/dist admin
ENV ADMIN_DIR=/app/admin PORT=3000
USER node
EXPOSE 3000
CMD ["node", "apps/server/src/main.ts"]
