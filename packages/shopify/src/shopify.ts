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
import { WORKING_APP_FIRST } from "./access.ts";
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
import {
  type Billing,
  type BillingState,
  createBilling,
  forgetPlan,
  type PaidApp,
} from "./billing.ts";
import { markChange, runChanges } from "./changes.ts";
import { type CollectionOrders, createCollectionOrders } from "./collection-order.ts";
import { runComparisons } from "./compare.ts";
import { describeError } from "./errors.ts";
import { createImports, type ImportStatus } from "./import.ts";
import { queueImport, queueImportAfterFailure } from "./import-queue.ts";
import { createKeptOrders, type KeptOrders, type OrderOf, runKeptOrders } from "./kept-orders.ts";
import { inPixelTurn, keepPixel, type PixelState, readPixelState, removePixel } from "./pixel.ts";
import { readLocales } from "./plan.ts";
import {
  describeWait,
  findShopsWithoutAccess,
  IS_UNCONFIRMED,
  isUndecided,
  lockShop,
} from "./removal.ts";
import type { RunOptions } from "./repeat.ts";
import {
  type AppRegistration,
  CLOCK_DIFFERENCE_S,
  claimedShopOf,
  InvalidIdTokenError,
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
  /** One of `apps`. Without it, no merchant pays in Shopify, and the server asks for no plan. */
  paidApp?: PaidApp | undefined;
  /** Gets only IDs and times. */
  log: (message: string) => void;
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
   * Gives what Shopify told about the plan when the shoppers get no products because of it. Asks only the
   * database.
   */
  findStopWithoutPlan(idToken: string): Promise<BillingState | undefined>;
  /**
   * Gives the client IDs of our apps that have an installation on the shop of this webhook, also an old
   * one. A stranger can write the headers too, so this does not tell if the webhook is correct.
   */
  findWebhookApps(headers: Headers): Promise<string[]>;
  /**
   * Does the work of a webhook. Throws an InvalidWebhookError when Shopify did not sign it. After
   * each other error, Shopify must send the webhook again. The result is safe in a log.
   *
   * It tries the secrets of the apps in `first`, and then all others, but not with `onlyFirst`. A
   * webhook of a different app has no work, because each change needs the installation of the app.
   */
  receiveWebhook(
    headers: Headers,
    body: Uint8Array,
    options?: { first?: string[]; onlyFirst?: boolean },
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
  /** Absent when no app of this server has plans in Shopify. */
  billing: Billing | undefined;
  /** Gives undefined when the shop never had an import, or when the app is not installed on it. */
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
  /** Also gives the permission back. False when the server cannot use one app, which then still counts. */
  stop(storeId: StoreId): Promise<boolean>;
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
 * The message shop/redact does not tell the time of the uninstall. Shopify sends it 48 hours after
 * that, and tries again for 4 hours. We do not know if a later try has a new time, so 2 more hours are
 * the margin. With a smaller number, a late message deletes the store of a merchant who came back
 * immediately. With a larger one, more stores wait for the operator: when app/uninstalled gets lost,
 * the server does not see that a merchant left in the first 6 hours after an opening.
 */
const UNINSTALL_BEFORE_REDACT_MS = 54 * 3_600_000;

/**
 * Shopify makes each ID token for 60 seconds. When our clock is more than that ahead, all of them look
 * too old, and nobody can open the app. So the time of our tokens is never this much too new.
 */
const MAX_MINUTES_AHEAD = 2;

/**
 * Shopify does not sign the time of a message. An uninstall in the future would refuse each later opening
 * until then. Use this before the question to Shopify, because the merchant can come back after it.
 */
const notInFuture = (time: Date) =>
  new Date(Math.min(time.getTime(), Date.now() + CLOCK_DIFFERENCE_S * 1000));

/** The documentation of Shopify says "invalid_request", but Shopify answers "invalid_grant". */
const DEAD_REFRESH_TOKEN = ["invalid_grant", "invalid_request"];

/** The server cannot use an app of a shop, and only a person can correct this. */
class LostAppError extends Error {
  override name = "LostAppError";
}

class UnreadableTokensError extends LostAppError {
  override name = "UnreadableTokensError";
}

const isFresh = ({ expiresAt }: StoredAccess) =>
  expiresAt.getTime() > Date.now() + REFRESH_BEFORE_MS;

/** The encrypted tokens decrypt only for this installation. */
const ownerOf = ({ clientId, shop }: Installation) => JSON.stringify([clientId, shop]);

/**
 * Also use it before work for a shop. The owner of a custom app has its secret, and can sign a token
 * or a webhook for the shop of a different app.
 */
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
  paidApp,
  log,
}: ShopifyOptions): Shopify {
  const catalog = createCatalog(pool);
  const people = createPeople(pool);
  const keys = createKeys(pool);
  const ruleSets = createRuleSets(pool);
  const vault = createVault(encryptionKey);
  const imports = createImports(pool, catalog, connectApi);
  const orders = createCollectionOrders(pool, connectApi);
  const billing = paidApp && createBilling(pool, connectApi, paidApp, log);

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
   * Both times are before the request, so that an uninstall after the answer is never late. A refresh
   * keeps `confirmedAt`, because it cannot start a new installation.
   */
  async function saveGrant(
    client: PoolClient,
    installation: Installation,
    { accessToken, refreshToken, expiresInMs, scopes }: Grant,
    requestedAt: Date,
    confirmedAt: Date,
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
         -- An opening saves the end of its second. The time of the tokens is exact, and replaces it.
         opened_at = case
           when shopify_installation.opened_at > excluded.opened_at + interval '1 second'
           then shopify_installation.opened_at else excluded.opened_at end,
         removed_at = null,
         uninstalled_at = null`,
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

  /** Does nothing when we have newer ones, or before Shopify confirms the app. */
  const saveScopes = (
    database: Pool | PoolClient,
    { clientId, shop }: Installation,
    scopes: string[],
    changedAt: Date,
  ) =>
    database.query(
      `update shopify_installation set scopes = $3, scopes_at = $4
       where shop = $1 and client_id = $2 and scopes_at <= $4 and not ${IS_UNCONFIRMED}`,
      [shop, clientId, scopes, changedAt],
    );

  /** With `uninstalledAt`, does nothing when the merchant gave access again after that time. */
  async function removeTokens(
    client: PoolClient,
    { clientId, shop }: Installation,
    uninstalledAt: Date | "infinity" = "infinity",
  ) {
    const { rowCount } = await client.query(
      `update shopify_installation set tokens = null, access_expires_at = null
       where shop = $1 and client_id = $2 and confirmed_at <= $3`,
      [shop, clientId, uninstalledAt],
    );
    if (rowCount) await forgetPlan(client, { shop, clientId }, paidApp);
  }

  /**
   * Only for a message of Shopify about an uninstall. Does nothing when Shopify gave tokens after that
   * time, or when an earlier message did it. An opening after that time stays, and stops the deletion.
   * The time of the removal is the present: a late message then deletes nothing immediately, and Shopify
   * does not sign the time in the header. When the clock of Shopify is ahead, the last tokens can be newer
   * than the present, and the removal must not be older than they are.
   */
  async function markRemoved(installation: Installation, uninstalledAt: Date) {
    const { clientId, shop } = installation;
    const found = await withShopLock(shop, async (client) => {
      await removeTokens(client, installation, uninstalledAt);
      const { rowCount } = await client.query(
        // When the clock of Shopify is ahead, the last tokens have the time of the ID token, in full
        // seconds. An uninstall in this second was before them or after them. The access then ends, but
        // the operator decides about the deletion.
        `update shopify_installation set removed_at = greatest(now(), confirmed_at), uninstalled_at = $3,
           opened_at = case
             when opened_at > $3 then opened_at
             when confirmed_at > scopes_at and $3 < confirmed_at + interval '1 second'
             then confirmed_at + interval '1 second' end
         where shop = $1 and client_id = $2 and confirmed_at <= $3 and tokens is null
           and opened_at is not null
           and (removed_at is null or removed_at < confirmed_at or opened_at <= $3)`,
        [shop, clientId, uninstalledAt],
      );
      if (rowCount) return findShopsWithoutAccess(client, shop);
      // The merchant can install the app and remove it again without an opening. The last uninstall
      // decides which ID token is too old. The time of the deletion stays.
      await client.query(
        `update shopify_installation
         set uninstalled_at = greatest(coalesce(uninstalled_at, removed_at), $3)
         where shop = $1 and client_id = $2 and confirmed_at <= $3 and tokens is null
           and removed_at >= confirmed_at`,
        [shop, clientId, uninstalledAt],
      );
      return [];
    });
    for (const { storeId, deletionAt } of found) {
      if (deletionAt) log(describeWait(storeId, deletionAt));
    }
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

    // The clock of Shopify can be some seconds ahead, and its webhooks have the time of that clock.
    const openedAt = new Date(Math.max(Date.now(), issuedAt.getTime()));
    // The time in an ID token has only full seconds. The app was there at this time or before it.
    const provenAt = new Date(issuedAt.getTime() + 1000);
    // This has its own transaction, so that the opening stays when Shopify gives no tokens or the server
    // stops. An app without a row gets one, because the merchant can change from one of our apps to a
    // different one. Only Shopify can confirm such an app, and until then its row counts less. A token
    // from before the uninstall changes nothing, and no token gives the access back.
    await withShopLock(shop, (client) =>
      client.query(
        `insert into shopify_installation as present
           (shop, client_id, scopes, scopes_at, confirmed_at, opened_at)
         select domain, $2, '{}', clock_timestamp(), '-infinity', $3
         from shopify_shop where domain = $1
         on conflict (shop, client_id) do update set
           opened_at = greatest(present.opened_at,
             case when present.confirmed_at = '-infinity' then excluded.opened_at else $4 end)
         where present.removed_at is null
           or $4 > coalesce(present.uninstalled_at, present.removed_at)`,
        [shop, installation.clientId, openedAt, provenAt],
      ),
    );

    const failure = await withShopLock(shop, async (client) => {
      // A different request can complete the work while this one waits.
      const stored = await readAccess(client, installation);
      if (isCurrent(stored)) return undefined;
      const requestedAt = new Date();
      const confirmedAt = new Date(Math.max(requestedAt.getTime(), issuedAt.getTime()));
      let grant: Grant;
      try {
        grant = await exchangeIdToken(shop, app, idToken);
      } catch (error) {
        // The merchant can continue to work while Shopify has a problem.
        const isTransient = error instanceof ShopifyError && error.isTransient;
        if (isTransient && isUsable(installation, stored)) return undefined;
        const isRefusal =
          error instanceof InvalidIdTokenError ||
          (error instanceof ShopifyError && error.isRefusal);
        if (isRefusal) {
          // A later opening waits for its own answer, so its row stays. The row of an earlier one
          // without an answer also stays.
          await client.query(
            `delete from shopify_installation
             where shop = $1 and client_id = $2 and opened_at <= $3
               and ${isUndecided("clock_timestamp()")}`,
            [shop, installation.clientId, openedAt],
          );
          // In the second of the uninstall, nobody knows which one was first. A token that is not valid is
          // from before it. Our settings can cause each other refusal.
          if (error instanceof InvalidIdTokenError) {
            await client.query(
              `update shopify_installation set opened_at =
                 case when $4 > coalesce(uninstalled_at, removed_at, '-infinity') then $4 end
               where shop = $1 and client_id = $2 and opened_at = $3`,
              [shop, installation.clientId, provenAt, issuedAt],
            );
          }
        } else {
          await client.query(
            `update shopify_installation set scopes_at = '-infinity'
             where shop = $1 and client_id = $2 and ${IS_UNCONFIRMED}`,
            [shop, installation.clientId],
          );
          // A refusal of a different opening possibly removed the row while this one waited.
          await client.query(
            `insert into shopify_installation
               (shop, client_id, scopes, scopes_at, confirmed_at, opened_at)
             select domain, $2, '{}', '-infinity', '-infinity', $3
             from shopify_shop where domain = $1
             on conflict do nothing`,
            [shop, installation.clientId, openedAt],
          );
        }
        // An error from here would take these changes back.
        return { error };
      }
      const known = await client.query("select from shopify_shop where domain = $1", [shop]);
      if (known.rowCount === 0) await createStoreFor(client, shop, grant.accessToken);
      await saveGrant(client, installation, grant, requestedAt, confirmedAt);
      const isNewInstallation = !stored;
      if (isNewInstallation) await queueImport(client, installation);
      return undefined;
    });
    if (failure) throw failure.error;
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
      if (!app) {
        throw new LostAppError(`The settings have no app registration ${installation.clientId}`);
      }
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

  /** The app that does the work is first. */
  async function findInstallations(storeId: StoreId) {
    const { rows } = await pool.query<Installation>(
      `select shopify_installation.shop, shopify_installation.client_id as "clientId"
       from shopify_installation
       join shopify_shop on domain = shopify_installation.shop
       left join shopify_import import on import.shop = domain
       where store_id = $1 and tokens is not null
       order by ${WORKING_APP_FIRST}`,
      [storeId],
    );
    return rows;
  }

  const askAs =
    (installation: Installation): Graphql =>
    async (query, variables) => {
      try {
        return await graphql(installation, query, variables);
      } catch (error) {
        // For the caller, it is also a missing answer of Shopify.
        throw error instanceof NoAccessError ? new ShopifyError(error.message) : error;
      }
    };

  /** Gives undefined for a store without an installed app. */
  async function askFor(storeId: StoreId): Promise<Graphql | undefined> {
    const [installation] = await findInstallations(storeId);
    return installation && askAs(installation);
  }

  const createOrderTracking = (url: string): OrderTracking => ({
    async read(storeId) {
      const ask = await askFor(storeId);
      return ask ? readPixelState(ask, { keys, storeId, url }) : "off";
    },
    start: (storeId) =>
      inPixelTurn(storeId, async () => {
        const [working, ...others] = await findInstallations(storeId);
        if (!working) return "off";
        const state = await keepPixel(askAs(working), { keys, storeId, url });
        if (state !== "on") return state;
        for (const other of others) {
          // The pixel is on, and the next comparison tries this again.
          await removePixel(askAs(other)).catch((error) =>
            log(`The pixel of a second app of store ${storeId} stays: ${describeError(error)}`),
          );
        }
        return state;
      }),
    stop: (storeId) =>
      inPixelTurn(storeId, async () => {
        let isComplete = true;
        for (const installation of await findInstallations(storeId)) {
          try {
            await removePixel(askAs(installation));
          } catch (error) {
            if (!(error instanceof LostAppError)) throw error;
            isComplete = false;
            log(`The pixel of an app of store ${storeId} stays: ${describeError(error)}`);
          }
        }
        return isComplete;
      }),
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
   * Throws when Shopify gives no answer about it. Usually, a closed shop and tokens that we cannot read
   * count as "not installed". With `onlyWithoutTokens`, only the end of the tokens does.
   */
  async function isInstalled(installation: Installation, { onlyWithoutTokens = false } = {}) {
    try {
      await graphql(installation, "{ shop { id } }");
      return true;
    } catch (error) {
      if (error instanceof NoAccessError) return false;
      const isClosed =
        error instanceof UnreadableTokensError ||
        (error instanceof ShopifyError && NO_ANSWER_ABOUT_ACCESS.includes(error.status ?? 0));
      if (onlyWithoutTokens || !isClosed) throw error;
      return false;
    }
  }

  /** The message can be an old one with a new time, so only Shopify knows if the app is installed. */
  async function processUninstall(webhook: Webhook) {
    const { shop, clientId, triggeredAt } = webhook;
    const toldAt = notInFuture(triggeredAt);
    const { rows } = await pool.query<{ uninstalledAt: Date; isAfterTokens: boolean }>(
      `select greatest(confirmed_at, $3) as "uninstalledAt", confirmed_at < $3 as "isAfterTokens"
       from shopify_installation
       where shop = $1 and client_id = $2
         and confirmed_at <= $3::timestamptz + interval '${MAX_MINUTES_AHEAD} minutes'`,
      [shop, clientId, toldAt],
    );
    // Without a row, the merchant came back after this uninstall, or the store is gone.
    if (!rows[0]) return;
    const { uninstalledAt, isAfterTokens } = rows[0];
    // Tokens that are newer than the message are of a merchant who came back, or our clock was ahead. Only
    // the end of these tokens tells the difference, because a merchant who came back can close the shop.
    if (!(await isInstalled(webhook, { onlyWithoutTokens: !isAfterTokens }))) {
      return markRemoved(webhook, uninstalledAt);
    }
    // The tokens possibly end some seconds after the message. Shopify sends it again after an error.
    if (isAfterTokens) {
      throw new ShopifyError("Shopify accepts the tokens of an app that a webhook calls removed");
    }
  }

  async function processWebhook(webhook: Webhook) {
    const { topic, shop, triggeredAt, payload } = webhook;
    switch (topic) {
      case "app/uninstalled":
        return processUninstall(webhook);

      case "app/scopes_update":
        return withShopLock(shop, async (client) => {
          await saveScopes(client, webhook, payload.current as string[], triggeredAt);
          if (!(await readAccess(client, webhook))) return;
          // The merchant can give or take the permission to change the order of a collection.
          await client.query(
            `update shopify_collection_order set due_at = now(), attempts = 0
             where shop = $1 and failure is not null`,
            [shop],
          );
        });

      case "shop/redact": {
        // Only the opening of a merchant who came back is newer than this time.
        const uninstalledAt = notInFuture(
          new Date(triggeredAt.getTime() - UNINSTALL_BEFORE_REDACT_MS),
        );
        // The merchant can come back in the 48 hours before this webhook, and the webhook of the
        // uninstall can get lost. Thus only Shopify knows if the app is installed.
        if (await isInstalled(webhook)) return;
        return markRemoved(webhook, uninstalledAt);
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
      await billing?.open(installation);
      return installation;
    },
    async needsSteps(idToken) {
      const { app, shop, userId } = verifyIdToken(idToken, apps);
      if (!(await readAccess(pool, { clientId: app.clientId, shop }))) return false;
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
      const { app, shop, userId } = verifyIdToken(idToken, apps);
      if (!(await readAccess(pool, { clientId: app.clientId, shop }))) return;
      await pool.query(
        "update shopify_staff set has_closed_steps = true where shop = $1 and user_id = $2",
        [shop, userId],
      );
    },
    async findStopWithoutPlan(idToken) {
      if (!billing) return undefined;
      const { shop } = verifyIdToken(idToken, apps);
      const { rows } = await pool.query<{ storeId: StoreId }>(
        'select store_id as "storeId" from shopify_shop where domain = $1',
        [shop],
      );
      if (!rows[0]) return undefined;
      const state = await billing.readNow(rows[0].storeId);
      return "isStopped" in state && state.isStopped ? state : undefined;
    },
    async findWebhookApps(headers) {
      const shop = claimedShopOf(headers);
      if (!shop) return [];
      const { rows } = await webhookPool.query<{ clientId: string }>(
        `select client_id as "clientId" from shopify_installation
         where shop = $1 and client_id = any($2)`,
        [shop, apps.map(({ clientId }) => clientId)],
      );
      return rows.map(({ clientId }) => clientId);
    },
    async receiveWebhook(headers, body, { first = [], onlyFirst = false } = {}) {
      const isFirst = ({ clientId }: AppRegistration) => first.includes(clientId);
      const others = onlyFirst ? [] : apps.filter((app) => !isFirst(app));
      const webhook = verifyWebhook(headers, body, [...apps.filter(isFirst), ...others]);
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
    billing,
    async readImport(installation) {
      const access = await readAccess(pool, installation);
      return access && imports.readStatus(installation.shop);
    },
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
        billing?.run(options),
      ]);
    },
  };
}
