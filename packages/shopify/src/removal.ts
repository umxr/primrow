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

/** Only one process at a time changes a shop, until the end of its transaction. */
export const lockShop = (client: PoolClient, shop: string) =>
  client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [shop]);

/**
 * SQL: this app has a saved uninstall, and no opening after it. Tokens can be newer than `removed_at`
 * when an old version of the server, which does not know it, used the database. It is never null.
 */
export const IS_REMOVED = `(tokens is null and opened_at is null
  and coalesce(removed_at >= confirmed_at, false))`;

/** SQL for all apps of a shop. Null when an app is not removed, or when nobody knows it. */
export const DELETION_AT = `case when bool_and(${IS_REMOVED})
  then max(removed_at) + interval '${DAYS_AFTER_UNINSTALL} days' end`;

/**
 * SQL that is true from the last uninstall to the deletion of the store. The access of the people and of
 * the secret keys ends for this time. False for a store that is not from Shopify.
 */
export const hasLeft: StoreCondition = (storeId) => `coalesce((
  select bool_and(${IS_REMOVED})
  from shopify_shop join shopify_installation on shop = domain
  where shopify_shop.store_id = ${storeId}
), false)`;

interface ShopWithoutAccess {
  shop: string;
  storeId: StoreId;
  /** Null when the server does not delete the store by itself. */
  deletionAt: Date | null;
  isDue: boolean | null;
}

/** Gives all shops without tokens, or only this one. The oldest removal is first. */
export async function findShopsWithoutAccess(database: Pool | PoolClient, shop?: string) {
  const { rows } = await database.query<ShopWithoutAccess>(
    `select *, "deletionAt" <= now() as "isDue"
     from (
       select domain as shop, store_id as "storeId", ${DELETION_AT} as "deletionAt"
       from shopify_shop join shopify_installation on shop = domain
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
 * open the app, and the server saves that before it asks Shopify for tokens. An old copy of the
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
      const isDeleted = await inTransaction(pool, async (client) => {
        // One store with a lock must not stop the others. The next run tries it again.
        await client.query("set local lock_timeout = '5s'");
        await lockShop(client, shop);
        // The merchant can come back, or a different server can delete the store, before the lock.
        const [current] = await findShopsWithoutAccess(client, shop);
        if (!current?.isDue) return false;
        // The work on the items also locks this row before the store.
        await client.query("select from shopify_import where shop = $1 for update", [shop]);
        // The search index goes after the transaction.
        await catalog.deleteStore(current.storeId, client);
        return true;
      });
      if (isDeleted) {
        log(`Store ${storeId} is deleted, ${DAYS_AFTER_UNINSTALL} days after the uninstall`);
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
