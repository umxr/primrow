<img src="assets/icon.svg" width="64" height="64" alt="">

# Primrow

Open source search and merchandising for e-commerce. Shopify comes first, and other platforms come later.

**Status:** early development. There are no search functions yet.

## Start the full system

You need Docker.

```sh
docker compose up --build
```

Open http://localhost:3000. The page shows the status of the database and the search engine.

Before you store real data, set `POSTGRES_PASSWORD` in a `.env` file. See `.env.example`.

## Develop

You need Node.js 24, pnpm and Docker.

```sh
pnpm install
cp .env.example .env
pnpm dev:services   # PostgreSQL and OpenSearch
pnpm dev            # server on port 3000, admin on port 5173
```

| Command         | Function                                       |
| --------------- | ---------------------------------------------- |
| `pnpm check`    | Install, lint, type checks, tests and build    |
| `pnpm smoke`    | Start the full system in Docker and examine it |
| `pnpm ci:local` | All CI jobs. Runs before each `git push`       |
| `pnpm format`   | Correct the format of all files                |

Do you use Claude Code? The repository contains its rules, a `verify` skill, a Stop hook and [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT licence), which gives the way of work for each change. See `CLAUDE.md` and `.claude/`.

## Structure

| Folder            | Contents                                       |
| ----------------- | ---------------------------------------------- |
| `apps/server`     | REST API and, later, background jobs           |
| `apps/admin`      | Admin portal                                   |
| `packages/search` | Search engine interface and OpenSearch adapter |

## Licence

[AGPL-3.0](LICENSE). The SDK, storefront components and theme extension will use the MIT licence.
