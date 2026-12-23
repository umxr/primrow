import { createCatalog, inTransaction, type Migrations, type StoreId } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { exchangeIdToken, type Grant, refreshGrant, requestGraphql, ShopifyError } from "./api.ts";
import {
  type AppRegistration,
  type ShopDomain,
  verifyIdToken,
  verifyWebhook,
  type Webhook,
} from "./signature.ts";
import { createVault } from "./vault.ts";

/** Apply these after the migrations of the core. */
export const migrations: Migrations = {
  prefix: "shopify/",
  folder: new URL("../migrations/", import.meta.url),
};

/** One app registration on one Shopify store. */
export interface Installation {
  clientId: string;
  /** The myshopify.com domain. */
  shop: string;
}

/** The app is not installed, or Shopify refused its tokens. The merchant must open the app. */
export class NoAccessError extends Error {
  override name = "NoAccessError";
}

export interface ShopifyOptions {
  /** Not the pool of the searches: a connection can wait many seconds for an answer of Shopify. */
  pool: Pool;
  apps: readonly AppRegistration[];
  /** 32 bytes. */
  encryptionKey: Uint8Array;
}

export interface Shopify {
  /** Throws an InvalidIdTokenError when Shopify did not make the token for one of our apps. */
  verifyIdToken(idToken: string): Installation;
  /** Makes sure that we have a store and valid tokens. The first time installs the app. */
  openApp(idToken: string): Promise<Installation>;
  /**
   * Does the work of a webhook. Throws an InvalidWebhookError when Shopify did not sign it. After
   * each other error, Shopify must send the webhook again. The result is safe in a log.
   */
  receiveWebhook(headers: Headers, body: Uint8Array): Promise<{ topic: string; shopId: string }>;
  /** For background jobs. The token is valid for some more minutes, so do not keep it. */
  accessToken(installation: Installation): Promise<string>;
  /** Gives the `data` of the answer. Throws a ShopifyError when the answer has errors. */
  graphql<T>(
    installation: Installation,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<T>;
}

/** We get a new access token this long before the present one expires. */
const REFRESH_BEFORE_MS = 5 * 60_000;

interface StoredAccess {
  shop: ShopDomain;
  tokens: Buffer;
  expiresAt: Date;
  confirmedAt: Date;
}

type Tokens = Pick<Grant, "accessToken" | "refreshToken">;

/** The answers for a store that is closed, frozen or deleted. A store in use never gives them. */
const CLOSED_STORE = [402, 403, 404, 423];

const isFresh = ({ expiresAt }: StoredAccess) =>
  expiresAt.getTime() > Date.now() + REFRESH_BEFORE_MS;

/** The encrypted tokens decrypt only for this installation. */
const ownerOf = ({ clientId, shop }: Installation) => JSON.stringify([clientId, shop]);

async function readAccess(
  database: Pool | PoolClient,
  { clientId, shop }: Installation,
): Promise<StoredAccess | undefined> {
  const { rows } = await database.query<StoredAccess>(
    `select shop, tokens, access_expires_at as "expiresAt", confirmed_at as "confirmedAt"
     from shopify_installation
     where shop = $1 and client_id = $2 and tokens is not null`,
    [shop, clientId],
  );
  return rows[0];
}

export function createShopify({ pool, apps, encryptionKey }: ShopifyOptions): Shopify {
  const catalog = createCatalog(pool);
  const vault = createVault(encryptionKey);

  /**
   * Only one process at a time changes a shop. Two requests for tokens at the same time make one of
   * the two results invalid, and the first installation has no row that we can lock.
   */
  function withShopLock<T>(shop: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return inTransaction(pool, async (client) => {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [shop]);
      return work(client);
    });
  }

  function decrypt(installation: Installation, { tokens }: StoredAccess): Tokens {
    try {
      return JSON.parse(vault.decrypt(tokens, ownerOf(installation)));
    } catch {
      throw new Error("The stored tokens do not decrypt. Examine ENCRYPTION_KEY");
    }
  }

  /** False also after a change of the encryption key, so that the next opening repairs the access. */
  function isUsable(installation: Installation, access: StoredAccess | undefined): boolean {
    if (!access || !isFresh(access)) return false;
    try {
      decrypt(installation, access);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * `requestedAt` is before the request, so that an uninstall after the answer is never late. A
   * refresh keeps `confirmedAt`, because it cannot start a new installation.
   */
  async function saveGrant(
    client: PoolClient,
    installation: Installation,
    { accessToken, refreshToken, expiresInMs, scopes }: Grant,
    requestedAt: Date,
    confirmedAt = requestedAt,
  ) {
    const tokens: Tokens = { accessToken, refreshToken };
    await client.query(
      `insert into shopify_installation
         (shop, client_id, tokens, access_expires_at, scopes, confirmed_at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (shop, client_id) do update set
         tokens = excluded.tokens,
         access_expires_at = excluded.access_expires_at,
         scopes = excluded.scopes,
         confirmed_at = excluded.confirmed_at`,
      [
        installation.shop,
        installation.clientId,
        vault.encrypt(JSON.stringify(tokens), ownerOf(installation)),
        new Date(requestedAt.getTime() + expiresInMs),
        scopes,
        confirmedAt,
      ],
    );
  }

  /** With `uninstalledAt`, does nothing when the merchant gave access again after that time. */
  async function removeTokens(
    client: PoolClient,
    { clientId, shop }: Installation,
    uninstalledAt: Date | "infinity" = "infinity",
  ) {
    await client.query(
      `update shopify_installation set tokens = null, access_expires_at = null
       where shop = $1 and client_id = $2 and confirmed_at <= $3`,
      [shop, clientId, uninstalledAt],
    );
  }

  async function createStoreFor(client: PoolClient, shop: ShopDomain, accessToken: string) {
    const { shopLocales } = await requestGraphql<{
      shopLocales: { locale: string; primary: boolean }[];
    }>(shop, accessToken, "{ shopLocales { locale primary } }");
    const primary = shopLocales.find((locale) => locale.primary);
    if (!primary) throw new ShopifyError("Shopify gave no primary locale", 200);
    const storeId = await catalog.createStore({ defaultLocale: primary.locale }, client);
    await client.query("insert into shopify_shop (domain, store_id) values ($1, $2)", [
      shop,
      storeId,
    ]);
  }

  async function openApp(idToken: string): Promise<Installation> {
    const { app, shop } = verifyIdToken(idToken, apps);
    const installation = { clientId: app.clientId, shop };
    if (isUsable(installation, await readAccess(pool, installation))) return installation;

    await withShopLock(shop, async (client) => {
      // A different request can complete the work while this one waits.
      if (isUsable(installation, await readAccess(client, installation))) return;
      const requestedAt = new Date();
      const grant = await exchangeIdToken(shop, app, idToken);
      const known = await client.query("select from shopify_shop where domain = $1", [shop]);
      if (known.rowCount === 0) await createStoreFor(client, shop, grant.accessToken);
      await saveGrant(client, installation, grant, requestedAt);
    });
    return installation;
  }

  async function validAccess(installation: Installation) {
    const open = (access: StoredAccess) => ({
      shop: access.shop,
      accessToken: decrypt(installation, access).accessToken,
    });
    const stored = await readAccess(pool, installation);
    if (stored && isFresh(stored)) return open(stored);

    const access = await withShopLock(installation.shop, async (client) => {
      const current = await readAccess(client, installation);
      if (!current) return undefined;
      // A different process can refresh the tokens while this one waits.
      if (isFresh(current)) return open(current);

      const app = apps.find(({ clientId }) => clientId === installation.clientId);
      if (!app) throw new Error(`The settings have no app registration ${installation.clientId}`);
      const { refreshToken } = decrypt(installation, current);
      const requestedAt = new Date();
      try {
        const grant = await refreshGrant(current.shop, app, refreshToken);
        await saveGrant(client, installation, grant, requestedAt, current.confirmedAt);
        return { shop: current.shop, accessToken: grant.accessToken };
      } catch (error) {
        if (!(error instanceof ShopifyError)) throw error;
        // With a wrong secret in the settings, the tokens of each merchant are still good.
        if (error.status === 401 && error.reason !== "invalid_client") {
          await removeTokens(client, installation);
          return undefined;
        }
        if (error.isTransient && current.expiresAt > new Date()) return open(current);
        throw error;
      }
    });
    if (!access) throw new NoAccessError("The merchant must open the app to give access again");
    return access;
  }

  async function graphql<T>(
    installation: Installation,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<T> {
    const { shop, accessToken } = await validAccess(installation);
    try {
      return await requestGraphql<T>(shop, accessToken, query, variables);
    } catch (error) {
      if (!(error instanceof ShopifyError && error.status === 401)) throw error;
    }
    await withShopLock(shop, async (client) => {
      const current = await readAccess(client, installation);
      if (current && decrypt(installation, current).accessToken === accessToken) {
        await removeTokens(client, installation);
      }
    });
    // This throws a NoAccessError, unless there are new tokens since the request.
    return graphql(installation, query, variables);
  }

  /**
   * The data goes only when no app registration has access to the shop. The app of the webhook must
   * know the shop, because the owner of a custom app can sign a webhook for the shop of another.
   */
  async function deleteStoreOf({ clientId, shop }: Installation) {
    await withShopLock(shop, async (client) => {
      const { rows } = await client.query<{ store_id: StoreId }>(
        `select store_id from shopify_shop
         join shopify_installation on shop = domain
         where domain = $1
         group by store_id
         having bool_or(client_id = $2) and bool_and(tokens is null)`,
        [shop, clientId],
      );
      if (rows[0]) await catalog.deleteStore(rows[0].store_id, client);
    });
  }

  async function processWebhook(webhook: Webhook) {
    const { topic, clientId, shop, triggeredAt, payload } = webhook;
    switch (topic) {
      case "app/uninstalled":
        return withShopLock(shop, (client) => removeTokens(client, webhook, triggeredAt));

      case "app/scopes_update":
        return withShopLock(shop, async (client) => {
          await client.query(
            `update shopify_installation set scopes = $3, confirmed_at = $4
             where shop = $1 and client_id = $2 and confirmed_at <= $4`,
            [shop, clientId, payload.current, triggeredAt],
          );
        });

      case "shop/redact":
        // The merchant can come back in the 48 hours before this webhook, and the webhook of the
        // uninstall can get lost. Thus only Shopify knows if the app is installed.
        await graphql(webhook, "{ shop { id } }").catch((error) => {
          if (error instanceof NoAccessError) return;
          if (!(error instanceof ShopifyError && CLOSED_STORE.includes(error.status ?? 0))) {
            throw error;
          }
          return withShopLock(shop, (client) => removeTokens(client, webhook, triggeredAt));
        });
        return deleteStoreOf(webhook);

      // customers/data_request and customers/redact need no work: we store no data of customers.
    }
  }

  return {
    verifyIdToken(idToken) {
      const { app, shop } = verifyIdToken(idToken, apps);
      return { clientId: app.clientId, shop };
    },
    openApp,
    async receiveWebhook(headers, body) {
      const webhook = verifyWebhook(headers, body, apps);
      await processWebhook(webhook);
      const { topic, shop, payload } = webhook;
      return { topic, shopId: String(payload.shop_id ?? shop) };
    },
    accessToken: async (installation) => (await validAccess(installation)).accessToken,
    graphql,
  };
}
