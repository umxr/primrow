# Build it from the root folder: docker build -f apps/demo/Dockerfile .
FROM node:24-slim AS base
RUN npm install --global pnpm@11.29.1
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY assets/icon.svg assets/
COPY assets/fonts assets/fonts
COPY packages packages
COPY apps/server apps/server
COPY apps/demo apps/demo
COPY examples/hydrogen examples/hydrogen

FROM base AS pages
RUN pnpm install --frozen-lockfile --filter @primrow/demo...
# The build writes these public values into the pages. A change needs a new build.
ARG VITE_PRIMROW_URL VITE_PRIMROW_KEY VITE_DEMO_URL
RUN pnpm --filter @primrow/demo build

FROM base
ENV NODE_ENV=production PORT=3001
RUN pnpm install --frozen-lockfile --prod --filter @primrow/demo...
# The server examines them at its start, and `seed.ts` writes the address into the store. They come after the installation, so that a new key does not
# install all packages again.
ARG VITE_PRIMROW_URL VITE_PRIMROW_KEY VITE_DEMO_URL
ENV VITE_PRIMROW_URL=$VITE_PRIMROW_URL VITE_PRIMROW_KEY=$VITE_PRIMROW_KEY VITE_DEMO_URL=$VITE_DEMO_URL
COPY --from=pages /app/apps/demo/build apps/demo/build
USER node
EXPOSE 3001
CMD ["node", "apps/demo/server.ts"]
