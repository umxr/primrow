import { type Catalog, createCatalog, inTransaction, type StoreId } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { describeError } from "./errors.ts";
import type { RunOptions } from "./repeat.ts";

/**
 * Shopify sends shop/redact 48 hours after the uninstall, but does not promise it for an app with
 * custom distribution. 7 days also give time for a late webhook and its retries, and for a merchant
 * who comes back. The API terms of Shopify permit 30 days at most.
 */
const DAYS_AFTER_UNINSTALL = 7;

/** Only one process at a time changes a shop, until the end of its transaction. */
export const lockShop = (client: PoolClient, shop: string) =>
  client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [shop]);

/** The caller has the lock of the shop. The search index goes after the transaction. */
export async function deleteStore(
  client: PoolClient,
  catalog: Catalog,
  shop: string,
  storeId: StoreId,
): Promise<void> {
  // The work on the items also locks this row before the store.
  await client.query("select from shopify_import where shop = $1 for update", [shop]);
  await catalog.deleteStore(storeId, client);
}

interface ShopWithoutAccess {
  shop: string;
  storeId: StoreId;
  /** Each app of the shop has a saved uninstall, and no opening after it. */
  isRemoved: boolean;
  isDue: boolean;
}

/** All shops, or only $1. `bool_and` ignores null, so no condition here can be null. */
const SHOPS_WITHOUT_ACCESS = `
  select domain as shop, store_id as "storeId",
    bool_and(opened_at is null and removed_at is not null) as "isRemoved",
    bool_and(
      opened_at is null
      and coalesce(removed_at, 'infinity') <= now() - ${DAYS_AFTER_UNINSTALL} * interval '1 day'
    ) as "isDue"
  from shopify_shop join shopify_installation on shop = domain
  where $1::text is null or domain = $1
  group by domain
  having bool_and(tokens is null)`;

/**
 * Deletes the data of each store whose merchant removed the app, when no shop/redact came. It cannot
 * ask Shopify first, because each request needs a token and the uninstall ended them all. The saved
 * facts are sufficient: a merchant who comes back must open the app, and that removes `removed_at`.
 * An old copy of the database does not have this opening, so scripts/server.sh sets `opened_at`.
 * Needs no app registration, because an operator can remove it before this.
 */
export async function deleteRemovedStores(pool: Pool, { signal, log }: RunOptions): Promise<void> {
  const catalog = createCatalog(pool);
  const { rows } = await pool.query<ShopWithoutAccess>(SHOPS_WITHOUT_ACCESS, [null]);
  for (const { shop, storeId, isRemoved, isDue } of rows) {
    if (signal.aborted) return;
    if (!isRemoved) {
      log(`Store ${storeId} has no access to Shopify, and the server does not delete it by itself`);
    }
    if (!isDue) continue;
    try {
      const isDeleted = await inTransaction(pool, async (client) => {
        await lockShop(client, shop);
        // The merchant can come back, or a different server can delete the store, before the lock.
        const { rows } = await client.query<ShopWithoutAccess>(SHOPS_WITHOUT_ACCESS, [shop]);
        if (!rows[0]?.isDue) return false;
        await deleteStore(client, catalog, shop, rows[0].storeId);
        return true;
      });
      if (isDeleted) {
        log(`Store ${storeId} is deleted, ${DAYS_AFTER_UNINSTALL} days after the uninstall`);
      }
    } catch (error) {
      log(`Store ${storeId} is not deleted after the uninstall: ${describeError(error)}`);
    }
  }
}
