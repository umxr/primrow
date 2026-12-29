import { createHash } from "node:crypto";
import { inTransaction, type StoreId } from "@primrow/core";
import type { Pool } from "pg";
import { WITH_ACCESS } from "./access.ts";
import { NoAccessError, ShopifyError } from "./api.ts";
import { type CollectionOrders, MAX_DELAY_S } from "./collection-order.ts";
import { describeError } from "./errors.ts";
import { type RunOptions, repeat } from "./repeat.ts";
import type { Installation } from "./shopify.ts";

const MAX_JOBS = 4;
/** A store with a slow Shopify must not stop the other ones. */
const MAX_JOBS_OF_SHOP = 2;
/** Each check reads the collection and asks the search engine one time or more. */
const SECONDS_BETWEEN_CHECKS = 15;
/** A large collection needs a longer check. All its checks take 2 % of the time of one job. */
const PAUSE_FACTOR = 50;
/** After a crash, a different server can do the work after this time. */
const CLAIM = "interval '1 minute'";
const MAX_WAIT_S = 600;
/** Before this number, a failure that can disappear is not a message for the merchant. */
const MANY_ATTEMPTS = 5;
const MAX_KEPT_ORDERS = 200;
const PERMISSION = "write_products";

type OrderFailure = "not_permitted" | "refused" | "unavailable";

export interface KeptOrder {
  id: string;
  /** "ending" tells that Shopify does not have the order of the merchant again. */
  state: "waiting" | "written" | "failed" | "ending";
  /** Only for a failed one, and for an end that failed. The server continues to try. */
  failure?: OrderFailure;
}

/** The collections whose order on Shopify comes from Primrow. */
export interface KeptOrders {
  read(storeId: StoreId): Promise<{ permitted: boolean; collections: KeptOrder[] }>;
  start(storeId: StoreId, collectionId: string): Promise<"started" | "not_permitted" | "too_many">;
  /** Gives false for a collection that has no order from Primrow. */
  stop(storeId: StoreId, collectionId: string): Promise<boolean>;
}

/** Gives all products of the collection in the order for shoppers, or undefined without it. */
export type OrderOf = (storeId: StoreId, collectionId: string) => Promise<string[] | undefined>;

/** `readScopes` asks Shopify for the present permissions of the store, and saves them. */
export function createKeptOrders(
  pool: Pool,
  readScopes: (storeId: StoreId) => Promise<void>,
): KeptOrders {
  /** A store can have two of our apps. The permission of the one that does not do the work is no help. */
  const isPermitted = async (storeId: StoreId) => {
    const { rowCount } = await pool.query(
      `select from shopify_shop join shopify_import import on import.shop = domain ${WITH_ACCESS}
       join shopify_installation app on app.shop = domain and app.client_id = installation.client_id
       where store_id = $1 and $2 = any(app.scopes)`,
      [storeId, PERMISSION],
    );
    return rowCount === 1;
  };

  return {
    async read(storeId) {
      const { rows } = await pool.query<{
        id: string;
        isWanted: boolean;
        isWritten: boolean;
        failure: OrderFailure | null;
      }>(
        `select collection_id as id, is_wanted as "isWanted", written_at is not null as "isWritten",
           failure
         from shopify_collection_order join shopify_shop on domain = shop
         where store_id = $1 order by collection_id`,
        [storeId],
      );
      return {
        permitted: await isPermitted(storeId),
        collections: rows.map(({ id, isWanted, isWritten, failure }) => {
          if (!isWanted) return { id, state: "ending", ...(failure && { failure }) };
          if (failure) return { id, state: "failed", failure };
          return { id, state: isWritten ? "written" : "waiting" };
        }),
      };
    },

    async start(storeId, collectionId) {
      if (!(await isPermitted(storeId))) {
        // The merchant can give the permission now, and its webhook comes later.
        await readScopes(storeId);
        if (!(await isPermitted(storeId))) return "not_permitted";
      }
      return inTransaction(pool, async (client) => {
        // Two requests at the same time must not both use the last place.
        await client.query("select from shopify_shop where store_id = $1 for no key update", [
          storeId,
        ]);
        // With a new `seen_at`, an active check of the previous order cannot save its result.
        const { rowCount } = await client.query(
          `insert into shopify_collection_order (shop, collection_id, seen_at)
           select domain, $2, clock_timestamp() from shopify_shop
           where store_id = $1 and (
             select count(*) from shopify_collection_order
             where shop = domain and collection_id <> $2
           ) < ${MAX_KEPT_ORDERS}
           on conflict (shop, collection_id) do update
             set is_wanted = true, due_at = now(), seen_at = excluded.seen_at,
               written_at = null, attempts = 0, failure = null`,
          [storeId, collectionId],
        );
        return rowCount === 0 ? "too_many" : "started";
      });
    },

    async stop(storeId, collectionId) {
      const { rowCount } = await pool.query(
        `update shopify_collection_order
         set is_wanted = false, due_at = now(), attempts = 0, failure = null, written = null
         from shopify_shop where domain = shop and store_id = $1 and collection_id = $2`,
        [storeId, collectionId],
      );
      return rowCount === 1;
    },
  };
}

interface Claim extends Installation {
  collectionId: string;
  storeId: StoreId;
  isWanted: boolean;
  written: Buffer | null;
  seenAt: string | null;
}

const CLAIM_NEXT = `
  with next as (
    select kept.shop, kept.collection_id, installation.client_id, store_id
    from shopify_collection_order kept
    join shopify_import import on import.shop = kept.shop
    join shopify_shop on domain = kept.shop
    join store on store.id = store_id ${WITH_ACCESS}
    where due_at <= now() and import.plan is not null and kept.shop <> all($1)
      -- The merchant can end the order also while the operator stopped Primrow for the store.
      and (stopped_at is null or not is_wanted)
    order by due_at
    limit 1
    for update of kept skip locked
  )
  update shopify_collection_order kept set due_at = now() + ${CLAIM}
  from next where kept.shop = next.shop and kept.collection_id = next.collection_id
  returning kept.shop, kept.collection_id as "collectionId", next.client_id as "clientId",
    store_id as "storeId", is_wanted as "isWanted", written, seen_at::text as "seenAt"`;

/** The merchant can turn the order off during the work, and then the next work must come now. */
const update = (changes: string) =>
  `update shopify_collection_order set ${changes}
   where shop = $1 and collection_id = $2 and is_wanted = $3`;
const TRY_SOON = update("due_at = now() + interval '3 seconds'");
/**
 * A new `seen_at` tells of a change on Shopify or of a new request during the work. Then the result
 * is old, and the next check comes now. A different job can have changed `due_at` in between.
 */
const IS_NEWEST = "seen_at::text is not distinct from $4";
const PAUSE = `due_at = now() + case when ${IS_NEWEST} then $5::float else 0 end * interval '1 second'`;
const COMPLETE = update(`
  written = case when ${IS_NEWEST} then $6::bytea end,
  written_at = case when ${IS_NEWEST} then coalesce(written_at, now()) else written_at end,
  attempts = 0, failure = null, ${PAUSE}`);
const SKIP = update(PAUSE);
/**
 * Our own write also changes `seen_at`, so a failure always has its pause. `least` ignores null.
 * Without an answer to a change, a try before the end of its time fails.
 */
const FAIL = update(`
  attempts = attempts + 1,
  failure = coalesce($4, case when attempts + 1 >= ${MANY_ATTEMPTS} then 'unavailable' end),
  due_at = least(
    now() + least(power(2, attempts), ${MAX_WAIT_S}) * interval '1 second',
    case when sent_at > now() - ${MAX_DELAY_S} * interval '1 second'
      then sent_at + ${MAX_DELAY_S} * interval '1 second' end
  )`);

/** Gives undefined for a failure that can disappear without an action. */
function failureOf(error: unknown): OrderFailure | undefined {
  if (!(error instanceof ShopifyError) || error.isTransient) return undefined;
  return error.codes.includes("ACCESS_DENIED") ? "not_permitted" : "refused";
}

const hashOf = (ids: string[]) => createHash("sha256").update(ids.join("\n")).digest();

/**
 * Compares the order that shoppers must see with the one on Shopify, until the signal stops it. The
 * rules, the time, the stock and the tags change that order, so it asks for it again and again. Only
 * a different order goes to Shopify.
 */
export async function runKeptOrders(
  { signal, log }: RunOptions,
  pool: Pool,
  orders: CollectionOrders,
  orderOf: OrderOf,
): Promise<void> {
  async function keep(claim: Claim) {
    const { shop, clientId, collectionId, storeId, isWanted, written, seenAt } = claim;
    const row = [shop, collectionId, isWanted];
    const installation = { shop, clientId };
    if (!isWanted) {
      const isDone = await orders.restoreCollection(installation, collectionId, signal);
      if (!isDone) await pool.query(TRY_SOON, row);
      return;
    }
    const start = performance.now();
    const ids = await orderOf(storeId, collectionId);
    const seconds = ((performance.now() - start) / 1000) * PAUSE_FACTOR;
    const pause = Math.max(SECONDS_BETWEEN_CHECKS, seconds);
    // Without the collection in the catalog, we do not know its order.
    if (!ids) return void (await pool.query(SKIP, [...row, seenAt, pause]));
    const hash = hashOf(ids);
    if (!written?.equals(hash)) {
      const isDone = await orders.orderCollection(installation, collectionId, ids, signal);
      if (!isDone) return void (await pool.query(SKIP, [...row, seenAt, pause]));
    }
    await pool.query(COMPLETE, [...row, seenAt, pause, hash]);
  }

  async function endAfter(error: unknown, { shop, collectionId, storeId, isWanted }: Claim) {
    // Without access, the claim waits until the merchant opens the app again.
    if (signal.aborted || error instanceof NoAccessError) return;
    const failure = failureOf(error);
    await pool.query(FAIL, [shop, collectionId, isWanted, failure]);
    log(`Store ${storeId} cannot order ${collectionId}: ${describeError(error)}`);
  }

  const active: string[] = [];
  const isFull = (shop: string) =>
    active.filter((each) => each === shop).length >= MAX_JOBS_OF_SHOP;
  await repeat({ signal, log }, "orders", async (track) => {
    while (active.length < MAX_JOBS) {
      const { rows } = await pool.query<Claim>(CLAIM_NEXT, [active.filter(isFull)]);
      const [claim] = rows;
      if (!claim) return;
      active.push(claim.shop);
      track(
        keep(claim)
          .catch((error) => endAfter(error, claim))
          .finally(() => active.splice(active.indexOf(claim.shop), 1)),
      );
    }
  });
}
