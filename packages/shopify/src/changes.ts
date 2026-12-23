import { type Catalog, inTransaction, type StoreCatalog, type StoreId } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { NoAccessError, ShopifyError } from "./api.ts";
import { describeError, isAboutData } from "./errors.ts";
import { type Item, isProductId, toCollection, toItemId, toProduct } from "./items.ts";
import type { Plan } from "./plan.ts";
import { readItem } from "./read-item.ts";
import { type RunOptions, repeat } from "./repeat.ts";
import type { ConnectApi } from "./shopify.ts";
import type { Webhook } from "./signature.ts";

/** One server reads this many items at the same time. */
const MAX_READS = 20;
/** Shopify limits the queries of each shop, and other shops must not wait for a busy one. */
const MAX_READS_OF_SHOP = 5;
/** After a crash, a different server can read the item after this time. */
const CLAIM = "interval '5 seconds'";
const RENEW_CLAIMS_MS = 1500;
/** The smallest plan of Shopify gives the points for some more reads in this time. */
const PAUSE_WHEN_THROTTLED_MS = 2000;
/** With the longer wait after each failure, this is about 25 minutes. */
const MAX_ATTEMPTS = 12;

/** A new mark of an item that has a row makes it equal to a new row, but keeps the last read. */
const mark = (items: string) => `
  insert into shopify_change (shop, item_id) ${items}
  on conflict (shop, item_id) do update set
    revision = default, marked_at = default, due_at = default, attempts = default`;

/** The app must know the shop, because the owner of an app can sign a webhook for any shop. */
const MARK_ONE = mark(
  "select shop, $3 from shopify_installation where shop = $1 and client_id = $2",
);
/** Marks each item with a change that the catalog does not have, if it does not wait already. */
const MARK_FOUND = mark(`
  select $1, id from unnest($2::text[], $3::timestamptz[]) as found (id, changed_at)
  where not exists (
    select from shopify_change
    where shop = $1 and item_id = id and (due_at is not null or updated_at = changed_at)
  )
  order by id`);

const TOPIC = /^(products|collections)\/(create|update|delete)$/;
const FOREIGN_KEY_VIOLATION = "23503";

/** Gives undefined when the webhook is not about one product or collection. */
function itemOf({ topic, payload }: Webhook): string | undefined {
  const [, items] = TOPIC.exec(topic) ?? [];
  const { id } = payload;
  if (!items || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return undefined;
  return toItemId(items === "products" ? "Product" : "Collection", id);
}

/**
 * Shopify signs only the body of a webhook, and the body does not have the shop. It also does not
 * promise the order of the webhooks. Thus a webhook is only a signal to read the item again.
 */
export async function markChange(pool: Pool, webhook: Webhook): Promise<void> {
  const itemId = itemOf(webhook);
  if (!itemId) return;
  await pool.query(MARK_ONE, [webhook.shop, webhook.clientId, itemId]).catch((error) => {
    const isDeletedNow = error.code === FOREIGN_KEY_VIOLATION;
    if (!isDeletedNow) throw error;
  });
}

export interface FoundItem {
  id: string;
  updatedAt: string;
}

export const markFound = (client: PoolClient, shop: string, items: FoundItem[]) =>
  client.query(MARK_FOUND, [
    shop,
    items.map(({ id }) => id),
    items.map(({ updatedAt }) => updatedAt),
  ]);

/** An item that this server reads now. */
interface Claim {
  shop: string;
  itemId: string;
  revision: string;
  /** The clock of the database before the first request. */
  readAt: Date;
  clientId: string;
  storeId: StoreId;
  plan: Plan;
}

/**
 * Takes the next items and shares the places between the shops. $1 and $2 are the shops with active
 * reads and their numbers, and $3 is the number of free places. In a shop, the newest change is
 * first, because an import does the oldest ones when there are too many.
 */
const CLAIM_NEXT = `
  with next as (
    select change.shop, change.item_id
    from shopify_import import
    left join unnest($1::text[], $2::integer[]) as active (shop, reads) on active.shop = import.shop
    cross join lateral (
      select *, row_number() over (order by marked_at desc) + coalesce(reads, 0) as place
      from (
        select shop, item_id, marked_at from shopify_change
        where shop = import.shop and due_at <= now()
          and (claimed_until is null or claimed_until <= now())
        order by marked_at desc
        limit ${MAX_READS_OF_SHOP} - coalesce(reads, 0)
        for update skip locked
      ) due
    ) change
    where import.plan is not null
    order by place, marked_at
    limit $3
  )
  update shopify_change change set claimed_until = now() + ${CLAIM}
  from next
  join shopify_import import using (shop)
  join shopify_shop on domain = next.shop
  where change.shop = next.shop and change.item_id = next.item_id
  returning change.shop, change.item_id as "itemId", change.revision, import.client_id as "clientId",
    store_id as "storeId", import.plan, clock_timestamp() as "readAt"`;

/** The rows that have a lock are in a transaction that saves their item. */
const RENEW = `
  update shopify_change set claimed_until = now() + ${CLAIM}
  where (shop, item_id) in (
    select change.shop, item_id from shopify_change change
    join unnest($1::text[], $2::text[]) as active (shop, id)
      on change.shop = active.shop and item_id = id
    where claimed_until is not null
    for update of change skip locked
  )`;

const endRead = (...changes: string[]) =>
  `update shopify_change set ${["claimed_until = null", ...changes].join(", ")}
   where shop = $1 and item_id = $2`;
/** A mark that came during the read has a new revision, and then the item stays due. */
const unlessMarked = (column: string, value: string) =>
  `${column} = case when revision = $3 then ${value} else ${column} end`;

const RELEASE = endRead();
const WAIT = endRead(
  unlessMarked("due_at", `now() + ${PAUSE_WHEN_THROTTLED_MS} * interval '1 millisecond'`),
);
/** The wait starts at 1 second and doubles to 8 minutes. The last failure ends the work. */
const FAIL = `${endRead(
  unlessMarked("attempts", "attempts + 1"),
  unlessMarked(
    "due_at",
    `case when attempts + 1 < ${MAX_ATTEMPTS}
       then now() + power(2, least(attempts, 9)) * interval '1 second' end`,
  ),
)} returning due_at is null as "isLast"`;
/** Changes nothing when the catalog has a later read. */
const COMPLETE = `${endRead(
  "read_at = $4",
  "updated_at = $5",
  unlessMarked("due_at", "null"),
)} and (read_at is null or read_at <= $4)`;

/** The catalog has a later read, or nothing must read the item now. */
class OldReadError extends Error {
  override name = "OldReadError";
}

/** Gives the operation that makes the catalog equal to Shopify. */
function toOperation(
  id: string,
  item: Item | undefined,
  plan: Plan,
): (store: StoreCatalog) => Promise<void> {
  if (isProductId(id)) {
    if (!item) return (store) => store.removeProducts([id]);
    const product = toProduct(item, plan);
    return (store) => store.saveProducts([product]);
  }
  const collection = item && toCollection(item, plan);
  return (store) =>
    collection ? store.saveCollections([collection]) : store.removeCollections([id]);
}

/** Reads each marked item again and saves it, until the signal stops it. */
export async function runChanges(
  { signal, log }: RunOptions,
  pool: Pool,
  catalog: Catalog,
  connectApi: ConnectApi,
): Promise<void> {
  const active = new Set<Claim>();
  const pausedUntil = new Map<string, number>();
  let renewAt = 0;

  /**
   * An import can have newer data than a read from before its bulk query, and a plan can be old.
   * Then the item stays due, so that the server reads it again.
   */
  function save(
    { shop, itemId, revision, readAt, plan, storeId }: Claim,
    updatedAt: string | undefined,
    operation: (store: StoreCatalog) => Promise<void>,
  ) {
    return inTransaction(pool, async (client) => {
      const { rows } = await client.query<{ isCurrent: boolean }>(
        `select plan = $2 and coalesce(reads_since <= $3, true) as "isCurrent"
           from shopify_import where shop = $1 for share`,
        [shop, plan, readAt],
      );
      if (!rows[0]?.isCurrent) {
        await client.query(RELEASE, [shop, itemId]);
        return;
      }
      await operation(catalog.forStore(storeId, client));
      // This is the last statement, so that a webhook for the same item does not wait for a save.
      const { rowCount } = await client.query(COMPLETE, [
        shop,
        itemId,
        revision,
        readAt,
        updatedAt,
      ]);
      if (rowCount === 0) throw new OldReadError("The catalog has a later read of the item");
    });
  }

  async function refresh(claim: Claim) {
    const { shop, clientId, itemId, plan, storeId } = claim;
    const item = await readItem(connectApi({ clientId, shop }, signal), plan, itemId);
    try {
      await save(claim, item?.updatedAt, toOperation(itemId, item, plan));
    } catch (error) {
      if (!isAboutData(error)) throw error;
      log(`Store ${storeId} cannot have ${itemId}: ${describeError(error)}`);
      await save(claim, item?.updatedAt, toOperation(itemId, undefined, plan));
    }
  }

  async function endAfter(error: unknown, { shop, itemId, revision, readAt, storeId }: Claim) {
    if (error instanceof OldReadError) return;
    if (signal.aborted) {
      await pool.query(RELEASE, [shop, itemId]);
    } else if (error instanceof NoAccessError) {
      // A new installation imports the full catalog, so only the marks from before it can go.
      await pool.query("delete from shopify_change where shop = $1 and marked_at < $2", [
        shop,
        readAt,
      ]);
    } else if (error instanceof ShopifyError && error.isThrottled) {
      pausedUntil.set(shop, Date.now() + PAUSE_WHEN_THROTTLED_MS);
      await pool.query(WAIT, [shop, itemId, revision]);
    } else {
      const { rows } = await pool.query<{ isLast: boolean }>(FAIL, [shop, itemId, revision]);
      if (!rows[0]?.isLast) return;
      log(`Store ${storeId} does not get the change of ${itemId}: ${describeError(error)}`);
    }
  }

  /** The number of active reads of each shop. A paused shop gets no more places. */
  function countReads() {
    const reads = new Map<string, number>();
    for (const { shop } of active) reads.set(shop, (reads.get(shop) ?? 0) + 1);
    for (const [shop, end] of pausedUntil) {
      if (end > Date.now()) reads.set(shop, MAX_READS_OF_SHOP);
      else pausedUntil.delete(shop);
    }
    return reads;
  }

  await repeat({ signal, log }, "changes", async (track) => {
    if (active.size > 0 && Date.now() >= renewAt) {
      const claims = [...active];
      await pool.query(RENEW, [claims.map(({ shop }) => shop), claims.map(({ itemId }) => itemId)]);
      renewAt = Date.now() + RENEW_CLAIMS_MS;
    }
    if (active.size === MAX_READS) return;
    const reads = countReads();
    const { rows } = await pool.query<Claim>(CLAIM_NEXT, [
      [...reads.keys()],
      [...reads.values()],
      MAX_READS - active.size,
    ]);
    for (const claim of rows) {
      active.add(claim);
      track(
        refresh(claim)
          .catch((error) => endAfter(error, claim))
          .finally(() => active.delete(claim)),
      );
    }
  });
}
