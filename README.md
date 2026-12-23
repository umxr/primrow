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

## Connect a Shopify store

The server starts without Shopify. To use Shopify, set these two settings together, for example in the `.env` file:

| Setting          | Value                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `SHOPIFY_APPS`   | `clientId:secret` for each app, with a comma between two apps                                   |
| `ENCRYPTION_KEY` | The key that encrypts the access tokens. Make it with `openssl rand -base64 32`. Keep it secret |

Keep a copy of `ENCRYPTION_KEY`. With a new key, the server cannot read the stored tokens. Then each merchant must open the app again.

To change the secret of an app, set `clientId:newSecret,clientId:oldSecret`. The server then uses the new secret for each new token. A store gets a new token when its merchant opens the app, so do not revoke the old secret in the Dev Dashboard before that. If you revoke it too early, the merchant must open the app again. One hour after you revoke the old secret, remove it from the setting.

### Use your own app

Shopify opens the app from the internet, so your server needs an HTTPS address. You also need [Shopify CLI](https://shopify.dev/docs/api/shopify-cli).

1. Run `shopify app config link` in this folder and make a new app. This writes a file with the name `shopify.app.<name>.toml`.
2. In that file, set `application_url` to the address of your server, and set `embedded = true`.
3. Copy the sections `[access_scopes]` and `[webhooks]` from `shopify.app.toml` to that file. Without the webhooks, the server does not know when a merchant removes the app.
4. Run `shopify app deploy --config <name>`.
5. Copy the client ID and the secret from the [Dev Dashboard](https://dev.shopify.com/dashboard) to `SHOPIFY_APPS`. Start the server again. If the store is not in your Shopify organization, also add the public IP address of your server to the IP allowlist of the app.
6. Install the app on your store from the Dev Dashboard, then open it. The page shows the domain of the connected store.

### Test on a development store

1. Do the steps in [Develop](#develop), but not `pnpm dev`.
2. Set `ENCRYPTION_KEY` in the `.env` file. Shopify CLI gives the client ID and the secret to the server.
3. Run `shopify app dev`. If you cannot use the app in `shopify.app.toml`, make your own app first and add `--config <name>`.
4. Open the preview link and install the app. The page shows the domain of the connected store.

After a change to `apps/admin`, start `shopify app dev` again, because the server uses the built page.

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

| Folder             | Contents                                                 |
| ------------------ | -------------------------------------------------------- |
| `apps/server`      | REST API and, later, background jobs                     |
| `apps/admin`       | Admin portal                                             |
| `packages/core`    | Product data model and database migrations               |
| `packages/search`  | Search engine interface and OpenSearch adapter           |
| `packages/shopify` | Shopify connector: installation, access tokens, webhooks |

The server applies the database migrations when it starts. To change the tables, add a `.sql` file to the `migrations` folder of the package. Do not change a file that is already on `main`, because the server applies each file only one time.

## Licence

[AGPL-3.0](LICENSE). The SDK, storefront components and theme extension will use the MIT licence.
