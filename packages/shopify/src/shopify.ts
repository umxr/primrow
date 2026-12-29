import {
  createCatalog,
  createKeys,
  createPeople,
  createRuleSets,
  createVault,
  inTransaction,
  type Migrations,
  type StoreId,
} from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import {
  exchangeIdToken,
  type Grant,
  type Graphql,
  NoAccessError,
  readUser,
  refreshGrant,
  requestGraphql,
  ShopifyError,
} from "./api.ts";
import { markChange, runChanges } from "./changes.ts";
import { type CollectionOrders, createCollectionOrders } from "./collection-order.ts";
import { runComparisons } from "./compare.ts";
import { createImports, type ImportStatus } from "./import.ts";
import { queueImport, queueImportAfterFailure } from "./import-queue.ts";
import { createKeptOrders, type KeptOrders, type OrderOf, runKeptOrders } from "./kept-orders.ts";
import { keepPixel, type PixelState, readPixelState, removePixel } from "./pixel.ts";
import { readLocales } from "./plan.ts";
import { deleteStore, lockShop } from "./removal.ts";
import type { RunOptions } from "./repeat.ts";
import {
  type AppRegistration,
  type ShopDomain,
  verifyIdToken,
  verifyWebhook,
  type Webhook,
} from "./signature.ts";
import { readThemeState, type ThemeState } from "./theme-connection.ts";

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

export interface ShopifyOptions {
  /** Not the pool of the searches: a connection can wait many seconds for an answer of Shopify. */
  pool: Pool;
  /**
   * Only for the webhooks of products and collections, which need one short statement. A webhook has
   * 5 seconds, and all connections of the other pool can wait for Shopify.
   */
  webhookPool: Pool;
  apps: readonly AppRegistration[];
  /** 32 bytes. */
  encryptionKey: Uint8Array;
  /** The address of the API for the shoppers. Without it, the themes get no connection. */
  publicUrl?: string | undefined;
  /** Without it, the server does not keep the order of the collections on Shopify. */
  orderOf?: OrderOf | undefined;
}

export interface Shopify extends CollectionOrders {
  /**
   * Throws an InvalidIdTokenError when Shopify did not make the token for one of our apps. An
   * expired token still tells which shop shows the page, but it must not give access to data.
   */
  verifyIdToken(idToken: string, options?: { acceptExpired?: boolean }): Installation;
  /**
   * Gives the person who has this ID token, and undefined when the app is not installed on the shop
   * or the person never opened it. Throws an InvalidIdTokenError as `verifyIdToken` does.
   */
  findPerson(idToken: string): Promise<{ id: string; storeId: StoreId } | undefined>;
  /**
   * Makes sure that we have a store and valid tokens, and that we know the person. The first time
   * installs the app and starts the import of the catalog.
   */
  openApp(idToken: string): Promise<Installation>;
  /**
   * Tells if the person must see the list of the first steps. False when the shoppers get products
   * from Primrow and the merchant published a rule, or when the person closed the list. Asks only the
   * database, so the page knows it before it shows something.
   */
  needsSteps(idToken: string): Promise<boolean>;
  closeSteps(idToken: string): Promise<void>;
  /**
   * Does the work of a webhook. Throws an InvalidWebhookError when Shopify did not sign it. After
   * each other error, Shopify must send the webhook again. The result is safe in a log.
   */
  receiveWebhook(
    headers: Headers,
    body: Uint8Array,
  ): Promise<{ topic: string; shopId: string | undefined }>;
  /** For background jobs. The token is valid for some more minutes, so do not keep it. */
  accessToken(installation: Installation): Promise<string>;
  /**
   * Gives the `data` of the answer. Throws a ShopifyError when the answer has errors. Without a
   * signal, it waits 5 seconds for the answer.
   */
  graphql<T>(
    installation: Installation,
    query: string,
    variables?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T>;
  /** Gives the domains of the shops. A store without a shop is absent. */
  nameStores(ids: StoreId[]): Promise<Map<StoreId, string>>;
  collectionOrders: KeptOrders;
  /** Absent when the server does not know its public address, because the pixel needs it. */
  orderTracking: OrderTracking | undefined;
  /** Gives undefined when the shop never had an import. */
  readImport(installation: Installation): Promise<ImportStatus | undefined>;
  /**
   * Tells if the blocks of the theme can use this server. Asks Shopify each time. Gives undefined
   * without an installed app.
   */
  readThemeState(installation: Installation): Promise<ThemeState | undefined>;
  /**
   * Keeps the catalogs of all shops equal to Shopify until the signal stops it. Each server process
   * runs it one time.
   */
  runJobs(options: RunOptions): Promise<void>;
}

/**
 * The pixel that tells the cart and the orders of the shoppers. Each function throws a ShopifyError
 * when Shopify does not answer.
 */
export interface OrderTracking {
  read(storeId: StoreId): Promise<PixelState>;
  /** Gives "off" when the merchant did not give the permission. */
  start(storeId: StoreId): Promise<PixelState>;
  /** Also gives the permission back. */
  stop(storeId: StoreId): Promise<void>;
}

/** Gives the API for the background work of one shop. The signal stops its requests. */
export type ConnectApi = (installation: Installation, signal: AbortSignal) => Graphql;

/** No person waits for the background work, and Shopify needs some seconds for a large query. */
const BACKGROUND_TIMEOUT_MS = 30_000;
/** We get a new access token this long before the present one expires. */
const REFRESH_BEFORE_MS = 5 * 60_000;

interface StoredAccess {
  shop: ShopDomain;
  tokens: Buffer;
  expiresAt: Date;
  confirmedAt: Date;
}

type Tokens = Pick<Grant, "accessToken" | "refreshToken">;

/**
 * The answers for a store that is closed, frozen or deleted. A store in use can also give them, for
 * example when our IP address is not on the allowlist.
 */
const NO_ANSWER_ABOUT_ACCESS = [402, 403, 404, 423];

/**
 * Shopify sends shop/redact 48 hours after the uninstall. One more hour keeps the store of a
 * merchant who came back immediately, also when Shopify is late.
 */
const UNINSTALL_BEFORE_REDACT_MS = 49 * 3_600_000;

/** The documentation of Shopify says "invalid_request", but Shopify answers "invalid_grant". */
const DEAD_REFRESH_TOKEN = ["invalid_grant", "invalid_request"];

class UnreadableTokensError extends Error {
  override name = "UnreadableTokensError";
}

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

export function createShopify({
  pool,
  webhookPool,
  apps,
  encryptionKey,
  publicUrl,
  orderOf,
}: ShopifyOptions): Shopify {
  const catalog = createCatalog(pool);
  const people = createPeople(pool);
  const keys = createKeys(pool);
  const ruleSets = createRuleSets(pool);
  const vault = createVault(encryptionKey);
  const imports = createImports(pool, catalog, connectApi);
  const orders = createCollectionOrders(pool, connectApi);

  /** The last work of each shop in this process. These promises never reject. */
  const queues = new Map<string, Promise<unknown>>();

  /**
   * Only one process at a time changes a shop. Two requests for tokens at the same time make one of
   * the two results invalid, and the first installation has no row that we can lock. In this
   * process, the work waits without a connection, so that one slow shop cannot take them all.
   */
  function withShopLock<T>(shop: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const result = (queues.get(shop) ?? Promise.resolve()).then(() =>
      inTransaction(pool, async (client) => {
        await lockShop(client, shop);
        return work(client);
      }),
    );
    const done = result
      .catch(() => {})
      .then(() => {
        if (queues.get(shop) === done) queues.delete(shop);
      });
    queues.set(shop, done);
    return result;
  }

  function decrypt(installation: Installation, { tokens }: StoredAccess): Tokens {
    try {
      return JSON.parse(vault.decrypt(tokens, ownerOf(installation)));
    } catch {
      throw new UnreadableTokensError("The stored tokens do not decrypt. Examine ENCRYPTION_KEY");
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
         (shop, client_id, tokens, access_expires_at, scopes, scopes_at, confirmed_at, opened_at)
       values ($1, $2, $3, $4, $5, $6, $7, $7)
       on conflict (shop, client_id) do update set
         tokens = excluded.tokens,
         access_expires_at = excluded.access_expires_at,
         scopes = excluded.scopes,
         scopes_at = excluded.scopes_at,
         confirmed_at = excluded.confirmed_at,
         opened_at = greatest(shopify_installation.opened_at, excluded.opened_at),
         removed_at = null`,
      [
        installation.shop,
        installation.clientId,
        vault.encrypt(JSON.stringify(tokens), ownerOf(installation)),
        new Date(requestedAt.getTime() + expiresInMs),
        scopes,
        requestedAt,
        confirmedAt,
      ],
    );
  }

  /** Does nothing when we have newer ones. */
  const saveScopes = (
    database: Pool | PoolClient,
    { clientId, shop }: Installation,
    scopes: string[],
    changedAt: Date,
  ) =>
    database.query(
      `update shopify_installation set scopes = $3, scopes_at = $4
       where shop = $1 and client_id = $2 and scopes_at <= $4`,
      [shop, clientId, scopes, changedAt],
    );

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

  /**
   * Only for a message of Shopify about an uninstall, after `removeTokens`. Does nothing when the
   * merchant opened the app after that time, or when an earlier message did it. The time of the
   * removal is the present: a late message then deletes nothing immediately, and Shopify does not
   * sign the time in the header.
   */
  async function markRemoved(
    client: PoolClient,
    { clientId, shop }: Installation,
    uninstalledAt: Date,
  ) {
    await client.query(
      `update shopify_installation set opened_at = null, removed_at = now()
       where shop = $1 and client_id = $2 and opened_at <= $3 and tokens is null`,
      [shop, clientId, uninstalledAt],
    );
  }

  async function createStoreFor(client: PoolClient, shop: ShopDomain, accessToken: string) {
    const { locale } = await readLocales((query) => requestGraphql(shop, accessToken, query));
    const storeId = await catalog.createStore({ defaultLocale: locale }, client);
    await client.query("insert into shopify_shop (domain, store_id) values ($1, $2)", [
      shop,
      storeId,
    ]);
  }

  /** Makes sure that we have the tokens of the present installation. */
  async function connect(idToken: string): Promise<Installation> {
    const { app, shop, issuedAt } = verifyIdToken(idToken, apps);
    const installation = { clientId: app.clientId, shop };
    // After an uninstall and a new installation, the old tokens are dead but look good. Only tokens
    // that are newer than the ID token are surely from the present installation.
    const isCurrent = (access: StoredAccess | undefined) =>
      isUsable(installation, access) && access !== undefined && access.confirmedAt >= issuedAt;
    if (isCurrent(await readAccess(pool, installation))) return installation;

    const failure = await withShopLock(shop, async (client) => {
      // A different request can complete the work while this one waits.
      const stored = await readAccess(client, installation);
      if (isCurrent(stored)) return undefined;
      const requestedAt = new Date();
      let grant: Grant;
      try {
        grant = await exchangeIdToken(shop, app, idToken);
      } catch (error) {
        if (!(error instanceof ShopifyError)) throw error;
        // We have no new tokens, but the ID token proves that the app is installed. Shopify can also
        // refuse them because of our settings, such as a wrong secret or IP address.
        await client.query(
          `update shopify_installation
           set opened_at = greatest(opened_at, $3), removed_at = null
           where shop = $1 and client_id = $2`,
          [shop, installation.clientId, issuedAt],
        );
        // The merchant can change from one of our apps to a different one, which has no row yet. The
        // others stay removed, but their time starts again.
        await client.query(
          `update shopify_installation set removed_at = now()
           where shop = $1 and client_id <> $2 and removed_at is not null`,
          [shop, installation.clientId],
        );
        // The merchant can continue to work while Shopify has a problem. An error that we throw
        // here removes the proof from the database.
        return error.isTransient && isUsable(installation, stored) ? undefined : error;
      }
      const known = await client.query("select from shopify_shop where domain = $1", [shop]);
      if (known.rowCount === 0) await createStoreFor(client, shop, grant.accessToken);
      await saveGrant(client, installation, grant, requestedAt);
      const isNewInstallation = !stored;
      if (isNewInstallation) await queueImport(client, installation);
      return undefined;
    });
    if (failure) throw failure;
    return installation;
  }

  const selectStaff = (database: Pool | PoolClient, shop: ShopDomain, userId: string) =>
    database.query("select from shopify_staff where shop = $1 and user_id = $2", [shop, userId]);

  /** Shopify tells the name of the user only for a new person. The app must be installed. */
  async function welcome(idToken: string) {
    const { app, shop, userId } = verifyIdToken(idToken, apps);
    if ((await selectStaff(pool, shop, userId)).rowCount) return;
    const user = await readUser(shop, app, idToken, userId);
    await withShopLock(shop, async (client) => {
      // The person can open the app two times at the same time.
      if ((await selectStaff(client, shop, userId)).rowCount) return;
      const { rows } = await client.query<{ storeId: StoreId }>(
        'select store_id as "storeId" from shopify_shop where domain = $1',
        [shop],
      );
      if (!rows[0]) throw new NoAccessError("The merchant must open the app again");
      const personId = await people.add(rows[0].storeId, user, client);
      await client.query(
        "insert into shopify_staff (shop, user_id, person_id) values ($1, $2, $3)",
        [shop, userId, personId],
      );
    });
  }

  /** `refused` is an access token that Shopify did not accept, although it did not expire. */
  async function validAccess(installation: Installation, refused?: string) {
    const open = (access: StoredAccess) => ({
      shop: access.shop,
      accessToken: decrypt(installation, access).accessToken,
    });
    const isGood = (access: StoredAccess) =>
      isFresh(access) && open(access).accessToken !== refused;
    const stored = await readAccess(pool, installation);
    if (stored && isGood(stored)) return open(stored);

    const access = await withShopLock(installation.shop, async (client) => {
      const current = await readAccess(client, installation);
      if (!current) return undefined;
      // A different process can refresh the tokens while this one waits.
      if (isGood(current)) return open(current);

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
        // Each other refusal, for example of a wrong secret in the settings, keeps the tokens.
        if (error.status === 401 && DEAD_REFRESH_TOKEN.includes(error.reason ?? "")) {
          await removeTokens(client, installation);
          return undefined;
        }
        const isAccepted = !refused && current.expiresAt > new Date();
        if (error.isTransient && isAccepted) return open(current);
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
    signal?: AbortSignal,
  ): Promise<T> {
    const { shop, accessToken } = await validAccess(installation);
    try {
      return await requestGraphql<T>(shop, accessToken, query, variables, signal);
    } catch (error) {
      if (!(error instanceof ShopifyError && error.status === 401)) throw error;
    }
    const next = await validAccess(installation, accessToken);
    return requestGraphql<T>(shop, next.accessToken, query, variables, signal);
  }

  /** The app that a merchant opened last is first. */
  async function findInstallations(storeId: StoreId) {
    const { rows } = await pool.query<Installation>(
      `select shop, client_id as "clientId" from shopify_installation
       join shopify_shop on domain = shop
       where store_id = $1 and tokens is not null
       order by confirmed_at desc`,
      [storeId],
    );
    return rows;
  }

  /** Gives undefined for a store without an installed app. */
  async function askFor(storeId: StoreId): Promise<Graphql | undefined> {
    const [installation] = await findInstallations(storeId);
    if (!installation) return undefined;
    return async (query, variables) => {
      try {
        return await graphql(installation, query, variables);
      } catch (error) {
        // For this function, it is also a missing answer of Shopify.
        throw error instanceof NoAccessError ? new ShopifyError(error.message) : error;
      }
    };
  }

  const createOrderTracking = (url: string): OrderTracking => ({
    async read(storeId) {
      const ask = await askFor(storeId);
      return ask ? readPixelState(ask, { keys, storeId, url }) : "off";
    },
    async start(storeId) {
      const ask = await askFor(storeId);
      return ask ? keepPixel(ask, { keys, storeId, url }) : "off";
    },
    async stop(storeId) {
      const ask = await askFor(storeId);
      if (ask) await removePixel(ask);
    },
  });

  /** The webhook about a new permission can come late. Without an answer, nothing changes. */
  async function readScopes(storeId: StoreId) {
    type Answer = { currentAppInstallation: { accessScopes: { handle: string }[] } };
    const query = "{ currentAppInstallation { accessScopes { handle } } }";
    for (const { shop, clientId } of await findInstallations(storeId)) {
      const askedAt = new Date();
      try {
        const answer = await graphql<Answer>({ shop, clientId }, query);
        const scopes = answer.currentAppInstallation.accessScopes.map(({ handle }) => handle);
        await saveScopes(pool, { shop, clientId }, scopes, askedAt);
      } catch (error) {
        if (!(error instanceof ShopifyError || error instanceof NoAccessError)) throw error;
      }
    }
  }

  function connectApi(installation: Installation, signal: AbortSignal): Graphql {
    return (query, variables) => {
      const timeout = AbortSignal.timeout(BACKGROUND_TIMEOUT_MS);
      return graphql(installation, query, variables, AbortSignal.any([signal, timeout]));
    };
  }

  /**
   * The data goes only when no app registration has access to the shop, and no merchant opened an
   * app after the uninstall. The app of the webhook must know the shop, because the owner of a
   * custom app can sign a webhook for the shop of another.
   */
  async function deleteStoreOf({ clientId, shop }: Installation, uninstalledAt: Date) {
    await withShopLock(shop, async (client) => {
      await markRemoved(client, { clientId, shop }, uninstalledAt);
      const { rows } = await client.query<{ store_id: StoreId }>(
        `select store_id from shopify_shop
         join shopify_installation on shop = domain
         where domain = $1
         group by store_id
         having bool_or(client_id = $2)
           and bool_and(tokens is null and opened_at is null)`,
        [shop, clientId],
      );
      if (!rows[0]) return;
      await deleteStore(client, catalog, shop, rows[0].store_id);
    });
  }

  async function processWebhook(webhook: Webhook) {
    const { topic, shop, triggeredAt, payload } = webhook;
    switch (topic) {
      case "app/uninstalled":
        return withShopLock(shop, async (client) => {
          await removeTokens(client, webhook, triggeredAt);
          await markRemoved(client, webhook, triggeredAt);
        });

      case "app/scopes_update":
        return withShopLock(shop, async (client) => {
          await saveScopes(client, webhook, payload.current as string[], triggeredAt);
          // The merchant can give or take the permission to change the order of a collection.
          await client.query(
            `update shopify_collection_order set due_at = now(), attempts = 0
             where shop = $1 and failure is not null`,
            [shop],
          );
        });

      case "shop/redact": {
        const uninstalledAt = new Date(triggeredAt.getTime() - UNINSTALL_BEFORE_REDACT_MS);
        // The merchant can come back in the 48 hours before this webhook, and the webhook of the
        // uninstall can get lost. Thus only Shopify knows if the app is installed.
        await graphql(webhook, "{ shop { id } }").catch((error) => {
          if (error instanceof NoAccessError) return;
          const isUnknown =
            error instanceof UnreadableTokensError ||
            (error instanceof ShopifyError && NO_ANSWER_ABOUT_ACCESS.includes(error.status ?? 0));
          if (!isUnknown) throw error;
          // Only the tokens of a merchant who came back are newer than the uninstall.
          return withShopLock(shop, (client) => removeTokens(client, webhook, uninstalledAt));
        });
        return deleteStoreOf(webhook, uninstalledAt);
      }

      // customers/data_request and customers/redact need no work: we store no data of customers.
      default:
        return markChange(webhookPool, webhook);
    }
  }

  return {
    verifyIdToken(idToken, options) {
      const { app, shop } = verifyIdToken(idToken, apps, options);
      return { clientId: app.clientId, shop };
    },
    async findPerson(idToken) {
      const { app, shop, userId } = verifyIdToken(idToken, apps);
      const { rows } = await pool.query<{ id: string; storeId: StoreId }>(
        `select person_id as id, store_id as "storeId" from shopify_shop
         join shopify_installation on shopify_installation.shop = domain
         join shopify_staff on shopify_staff.shop = domain
         where domain = $1 and client_id = $2 and tokens is not null and user_id = $3`,
        [shop, app.clientId, userId],
      );
      return rows[0];
    },
    async openApp(idToken) {
      const installation = await connect(idToken);
      await welcome(idToken);
      await queueImportAfterFailure(pool, installation);
      return installation;
    },
    async needsSteps(idToken) {
      const { shop, userId } = verifyIdToken(idToken, apps);
      const { rows } = await pool.query<{ storeId: StoreId }>(
        `select store_id as "storeId" from shopify_shop
         where domain = $1 and not exists (
           select from shopify_staff where shop = domain and user_id = $2 and has_closed_steps
         )`,
        [shop, userId],
      );
      if (!rows[0]) return false;
      const { storeId } = rows[0];
      const [isLive, versions] = await Promise.all([
        keys.hasLive(storeId),
        ruleSets.listVersions(storeId),
      ]);
      return !isLive || versions.length === 0;
    },
    async closeSteps(idToken) {
      const { shop, userId } = verifyIdToken(idToken, apps);
      await pool.query(
        "update shopify_staff set has_closed_steps = true where shop = $1 and user_id = $2",
        [shop, userId],
      );
    },
    async receiveWebhook(headers, body) {
      const webhook = verifyWebhook(headers, body, apps);
      await processWebhook(webhook);
      return { topic: webhook.topic, shopId: webhook.shopId };
    },
    accessToken: async (installation) => (await validAccess(installation)).accessToken,
    graphql,
    async nameStores(ids) {
      const { rows } = await pool.query<{ id: StoreId; domain: string }>(
        "select store_id as id, domain from shopify_shop where store_id = any($1)",
        [ids],
      );
      return new Map(rows.map(({ id, domain }) => [id, domain]));
    },
    ...orders,
    collectionOrders: createKeptOrders(webhookPool, readScopes),
    orderTracking: publicUrl ? createOrderTracking(publicUrl) : undefined,
    readImport: ({ shop }) => imports.readStatus(shop),
    async readThemeState(installation) {
      const { rows } = await pool.query<{ storeId: StoreId }>(
        'select store_id as "storeId" from shopify_shop where domain = $1',
        [installation.shop],
      );
      if (!rows[0]) return undefined;
      if (!publicUrl) return "no_address";
      const ask: Graphql = (query, variables) => graphql(installation, query, variables);
      try {
        return await readThemeState(ask, { keys, storeId: rows[0].storeId, url: publicUrl });
      } catch (error) {
        if (error instanceof NoAccessError) return undefined;
        throw error;
      }
    },
    async runJobs(options) {
      await Promise.all([
        imports.run(options),
        runChanges(options, pool, catalog, connectApi),
        runComparisons(options, pool, connectApi, publicUrl),
        orderOf && runKeptOrders(options, pool, orders, orderOf),
      ]);
    },
  };
}
