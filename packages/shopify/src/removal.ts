import { createCatalog, inTransaction, type StoreCondition, type StoreId } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { describeError } from "./errors.ts";
import type { RunOptions } from "./repeat.ts";

/**
 * Shopify sends shop/redact 48 hours after the uninstall, but does not promise it for an app with
 * custom distribution. 7 days also give time for a late webhook and its retries, and for a merchant
 * who comes back. Shopify permits 30 days:
 * https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
 */
const DAYS_AFTER_UNINSTALL = 7;
/**
 * For a shop with an opening of a new app that got no answer of Shopify. The merchant then has 7 days or
 * more to open the app again. This limit does not move with a later opening, so that no data stays for
 * longer than Shopify permits. A later refusal does not take it back, because the operator already knows
 * this time, and Shopify can also refuse an app that is there.
 */
const DAYS_WITH_UNCONFIRMED_APP = 14;
/** An opening needs less than 20 seconds. After this time, the server stopped before the answer. */
const MINUTES_TO_DECIDE = 2;

/** Only one process at a time changes a shop, until the end of its transaction. */
export const lockShop = (client: PoolClient, shop: string) =>
  client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [shop]);

/** SQL: Shopify never gave tokens to this app for this shop. An opening makes such a row. */
export const IS_UNCONFIRMED = "(tokens is null and confirmed_at = '-infinity')";

/**
 * SQL: the first opening of such an app waits for Shopify. Until then, the time of the deletion stays,
 * and the server does not delete the store. For this row, `scopes_at` is the time of the first opening,
 * or '-infinity' after an opening without an answer.
 */
export const isUndecided = (now: "now()" | "clock_timestamp()") =>
  `(${IS_UNCONFIRMED} and scopes_at > ${now} - interval '${MINUTES_TO_DECIDE} minutes')`;
const IS_UNDECIDED = isUndecided("now()");

/**
 * SQL: this app has a saved uninstall, and Shopify gave no tokens after it. Tokens can be newer than
 * `removed_at` when an old version of the server, which does not know it, used the database.
 */
const IS_UNINSTALLED = "(tokens is null and coalesce(removed_at >= confirmed_at, false))";

/**
 * SQL: this app does not keep the store. After an uninstall, an opening without an answer of Shopify
 * keeps it, because the merchant possibly came back. It is null only for a shop without an app row in a
 * left join. Such a shop then gets no time for a deletion, so do not replace this null.
 */
export const IS_REMOVED = `(${IS_UNCONFIRMED} or ${IS_UNINSTALLED} and opened_at is null)`;

/** SQL for all apps of a shop: the days from the last uninstall to the deletion. */
const DAYS = `case when bool_or(${IS_UNCONFIRMED} and not ${IS_UNDECIDED})
  then ${DAYS_WITH_UNCONFIRMED_APP} else ${DAYS_AFTER_UNINSTALL} end`;

/** SQL for all apps of a shop. Null when an app is not removed, or when nobody knows it. */
export const DELETION_AT = `case when bool_and(${IS_REMOVED})
  then max(removed_at) filter (where not ${IS_UNCONFIRMED}) + ${DAYS} * interval '1 day' end`;

/**
 * SQL that is true from the last uninstall until Shopify gives new tokens to an app. The access of the
 * people and of the secret keys ends for this time. An opening alone does not end it, and neither does
 * `opened_at` after a restore. False for a store that is not from Shopify.
 */
export const hasLeft: StoreCondition = (storeId) => `coalesce((
  select bool_and(${IS_UNCONFIRMED} or ${IS_UNINSTALLED})
  from shopify_shop join shopify_installation on shop = domain
  where shopify_shop.store_id = ${storeId}
), false)`;

interface ShopWithoutAccess {
  shop: string;
  storeId: StoreId;
  /** Null when the server does not delete the store by itself. */
  deletionAt: Date | null;
  isDue: boolean | null;
  /** From the last uninstall to the deletion. */
  days: number;
}

/**
 * Gives all shops without tokens, or only this one. The oldest removal is first. A shop without an app
 * row has no time for a deletion, so the log names it.
 */
export async function findShopsWithoutAccess(database: Pool | PoolClient, shop?: string) {
  const { rows } = await database.query<ShopWithoutAccess>(
    `select *, "deletionAt" <= now() and not "isUndecided" as "isDue"
     from (
       select domain as shop, store_id as "storeId", ${DELETION_AT} as "deletionAt",
         ${DAYS} as days, bool_or(${IS_UNDECIDED}) as "isUndecided"
       from shopify_shop left join shopify_installation on shop = domain
       where $1::text is null or domain = $1
       group by domain
       having bool_and(tokens is null)
     ) shops
     order by "deletionAt"`,
    [shop],
  );
  return rows;
}

export const describeWait = (storeId: StoreId, deletionAt: Date) =>
  `Store ${storeId} has no app now. If no merchant opens one, its data goes after ${deletionAt.toISOString()}`;

const LOCK_TIMEOUT = "55P03";

/**
 * The only code that deletes a store. It cannot ask Shopify first, because each request needs a token
 * and the uninstall ended them all. The saved facts are sufficient: a merchant who comes back must
 * open the app, and the server saves that before it asks Shopify for tokens. For a new app, this only
 * gives more time until Shopify confirms it. An old copy of the
 * database does not have this opening, so scripts/server.sh sets `opened_at`.
 * Needs no app registration, because an operator can remove it before this.
 */
export async function deleteRemovedStores(pool: Pool, { signal, log }: RunOptions): Promise<void> {
  const catalog = createCatalog(pool);
  for (const { shop, storeId, deletionAt, isDue } of await findShopsWithoutAccess(pool)) {
    if (signal.aborted) return;
    if (!isDue) {
      const noAccess = `Store ${storeId} has no access to Shopify, and the server does not delete it by itself`;
      log(deletionAt ? describeWait(storeId, deletionAt) : noAccess);
      continue;
    }
    try {
      const days = await inTransaction(pool, async (client) => {
        // One store with a lock must not stop the others. The next run tries it again.
        await client.query("set local lock_timeout = '5s'");
        await lockShop(client, shop);
        // The merchant can come back, or a different server can delete the store, before the lock.
        const [current] = await findShopsWithoutAccess(client, shop);
        if (!current?.isDue) return undefined;
        // The work on the items also locks this row before the store.
        await client.query("select from shopify_import where shop = $1 for update", [shop]);
        // The search index goes after the transaction.
        await catalog.deleteStore(current.storeId, client);
        return current.days;
      });
      if (days) {
        log(`Store ${storeId} is deleted, ${days} days after the uninstall`);
      }
    } catch (error) {
      const reason = describeError(error);
      log(
        reason === LOCK_TIMEOUT
          ? `Store ${storeId} is busy, so the next run tries to delete it`
          : `Store ${storeId} is not deleted after the uninstall: ${reason}`,
      );
    }
  }
}
