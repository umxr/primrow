import { type Catalog, inTransaction, type StoreCatalog, type StoreId } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { WITH_ACCESS } from "./access.ts";
import { ShopifyError } from "./api.ts";
import {
  forgetMerchantOrder,
  readInMerchantOrder,
  readMerchantOrders,
  updateMerchantOrder,
} from "./collection-order.ts";
import { describeError, isAboutData } from "./errors.ts";
import { type Item, isProductId, toCollection, toItemId, toProduct } from "./items.ts";
import { findMovedCollections, MAX_PRODUCTS_OF_LOOK } from "./memberships.ts";
import type { Plan } from "./plan.ts";
import { PAUSE_WHEN_THROTTLED_MS, readItem } from "./read-item.ts";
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
/** With the longer wait after each failure, this is about 25 minutes. */
const MAX_ATTEMPTS = 12;
/**
 * Shopify can calculate the products of an automated collection after it tells the change of the
 * product. A change must be in the index after 10 seconds, so the look cannot be much later.
 */
const LOOK_AFTER_MS = 3000;

/**
 * A page of 250 products of a collection costs 14 points, and the smallest plan of Shopify gives 100
 * points each second. The queue uses 10 % of them. The first pages of each comparison and the
 * collections of one page are free.
 */
const SECONDS_FOR_PAGE = 1.4;
export const SECONDS_BETWEEN_COMPARISONS = 5 * 60;

/**
 * `items` gives the shop, the ID and the time of the next read. A new mark of an item that has a row
 * makes it equal to a new row, but keeps the last read and the first time when the server had to read a
 * change after it. A webhook can arrive while a comparison adds a wait for the same item, and then the
 * item does not wait.
 */
export const mark = (items: string) => `
  insert into shopify_change (shop, item_id, due_at, unread_since)
  select *, due_at from (${items}) as item (shop, item_id, due_at)
  on conflict (shop, item_id) do update set
    revision = default, marked_at = default, due_at = least(shopify_change.due_at, excluded.due_at),
    unread_since = least(shopify_change.unread_since, excluded.unread_since), attempts = default`;

/**
 * The app must have access, because the owner of an app can sign a webhook for any shop. A shop that
 * gives the access back gets a new import, which finds each change.
 */
const MARK_ONE = mark(
  `select shop, $3, clock_timestamp() from shopify_installation
   where shop = $1 and client_id = $2 and tokens is not null`,
);
/**
 * Marks each item with a change that the catalog does not have, if it does not wait already. On
 * Shopify, a change of one product also changes the time of each collection that contains it. In a
 * busy shop, each comparison thus finds all large collections. They wait in a queue for each shop:
 * the smallest is first, and a new one comes after those of the same size that wait already.
 */
const MARK_FOUND = mark(`
  select $1, id, clock_timestamp() + greatest(0, seconds) * interval '1 second'
  from (
    select id, due_at,
      case when pages > 1 then
        sum(pages) over (order by pages, due_at is null, id) * ${SECONDS_FOR_PAGE}
          - ${SECONDS_BETWEEN_COMPARISONS}
      end as seconds
    from unnest($2::text[], $3::timestamptz[], $4::integer[]) as found (id, changed_at, pages)
    left join shopify_change on shop = $1 and item_id = id
    where due_at is not null or updated_at is distinct from changed_at
  ) queue
  where due_at is null
  order by id`);

/**
 * Marks collections with different products on Shopify. Many products can go into them one after the
 * other. So the time from the last read of a collection becomes longer with its pages, and with those
 * of the smaller collections that changed with it.
 */
const MARK_MOVED = mark(`
  select $1, id, greatest(clock_timestamp(), read_at + seconds * interval '1 second')
  from (
    select id, sum(pages) over (order by pages, id) * ${SECONDS_FOR_PAGE} as seconds
    from unnest($2::text[], $3::integer[]) as found (id, pages)
  ) moved
  left join shopify_change on shop = $1 and item_id = id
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
  /** The number of pages of its products. Zero for a product, which does not wait. */
  pages: number;
}

export const markFound = (client: PoolClient, shop: string, items: FoundItem[]) =>
  client.query(MARK_FOUND, [
    shop,
    items.map(({ id }) => id),
    items.map(({ updatedAt }) => updatedAt),
    items.map(({ pages }) => pages),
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
    select change.shop, change.item_id, installation.client_id
    from shopify_import import ${WITH_ACCESS}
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
  returning change.shop, change.item_id as "itemId", change.revision, next.client_id as "clientId",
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
const unlessMarked = (column: string, value: string, otherwise = column) =>
  `${column} = case when revision = $3 then ${value} else ${otherwise} end`;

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
  unlessMarked("unread_since", "null", "marked_at"),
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

/** The changed products of a shop whose collections this server must compare, and the time for it. */
interface Look {
  /** The last read of a product. */
  claim: Claim;
  dueAt: Map<string, number>;
  isActive: boolean;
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
  /** Only in memory: the next comparison finds the changes when the server stops before a look. */
  const looks = new Map<string, Look>();
  let renewAt = 0;

  /**
   * An import can have newer data than a read from before its bulk query, and a plan can be old. A
   * read from before the start of an import can bring back an item that is not on Shopify now, and
   * the import does not remove an item with a later save. Then the item stays due, so that the
   * server reads it again.
   */
  function save(
    { shop, itemId, revision, readAt, plan, storeId }: Claim,
    updatedAt: string | undefined,
    operation: (store: StoreCatalog, client: PoolClient) => Promise<unknown>,
  ) {
    return inTransaction(pool, async (client) => {
      const { rows } = await client.query<{ isCurrent: boolean }>(
        `select plan = $2 and greatest(reads_since, started_at) <= $3 as "isCurrent"
           from shopify_import where shop = $1 for share`,
        [shop, plan, readAt],
      );
      if (!rows[0]?.isCurrent) {
        await client.query(RELEASE, [shop, itemId]);
        return;
      }
      await operation(catalog.forStore(storeId, client), client);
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
    const graphql = connectApi({ clientId, shop }, signal);
    const saved = isProductId(itemId)
      ? undefined
      : (await readMerchantOrders(pool, shop, [itemId])).get(itemId);
    const { item, order } = saved
      ? { ...(await readInMerchantOrder(graphql, plan, itemId, saved)) }
      : { item: await readItem(graphql, plan, itemId) };
    const operation = toOperation(itemId, item, plan);
    try {
      await save(claim, item?.updatedAt, async (store, client) => {
        await operation(store);
        if (saved && order) await updateMerchantOrder(client, shop, itemId, saved, order);
        else if (saved) await forgetMerchantOrder(client, shop, itemId);
      });
      if (item && isProductId(itemId)) lookLater(claim);
    } catch (error) {
      if (!isAboutData(error)) throw error;
      log(`Store ${storeId} cannot have ${itemId}: ${describeError(error)}`);
      await save(claim, item?.updatedAt, toOperation(itemId, undefined, plan));
    }
  }

  async function endAfter(error: unknown, { shop, itemId, revision, storeId }: Claim) {
    if (error instanceof OldReadError) return;
    if (signal.aborted) {
      await pool.query(RELEASE, [shop, itemId]);
    } else if (error instanceof ShopifyError && error.isThrottled) {
      pausedUntil.set(shop, Date.now() + PAUSE_WHEN_THROTTLED_MS);
      await pool.query(WAIT, [shop, itemId, revision]);
    } else {
      const { rows } = await pool.query<{ isLast: boolean }>(FAIL, [shop, itemId, revision]);
      if (!rows[0]?.isLast) return;
      log(`Store ${storeId} does not get the change of ${itemId}: ${describeError(error)}`);
    }
  }

  function lookLater(claim: Claim) {
    const look = looks.get(claim.shop) ?? { claim, dueAt: new Map(), isActive: false };
    look.claim = claim;
    look.dueAt.set(claim.itemId, Date.now() + LOOK_AFTER_MS);
    looks.set(claim.shop, look);
  }

  /** Marks the collections that these products went into or out of. */
  async function lookAtCollections({ shop, clientId, storeId }: Claim, productIds: string[]) {
    const graphql = connectApi({ clientId, shop }, signal);
    const moved = await findMovedCollections(graphql, catalog.forStore(storeId), productIds);
    if (moved.length === 0) return;
    await pool.query(MARK_MOVED, [
      shop,
      moved.map(({ id }) => id),
      moved.map(({ products }) => Math.max(1, Math.ceil(products / 250))),
    ]);
  }

  /** Starts one look for each shop that has products to compare. */
  function startLooks(track: (work: Promise<void>) => void) {
    const now = Date.now();
    for (const [shop, look] of looks) {
      if (look.isActive || (pausedUntil.get(shop) ?? 0) > now) continue;
      const productIds = [...look.dueAt]
        .filter(([, dueAt]) => dueAt <= now)
        .slice(0, MAX_PRODUCTS_OF_LOOK)
        .map(([id]) => id);
      if (productIds.length === 0) continue;
      for (const id of productIds) look.dueAt.delete(id);
      look.isActive = true;
      track(
        lookAtCollections(look.claim, productIds)
          .catch((error) => {
            if (signal.aborted) return;
            if (error instanceof ShopifyError && error.isThrottled) {
              pausedUntil.set(shop, Date.now() + PAUSE_WHEN_THROTTLED_MS);
              for (const id of productIds) if (!look.dueAt.has(id)) look.dueAt.set(id, 0);
              return;
            }
            const { storeId } = look.claim;
            const count = productIds.length;
            log(
              `Store ${storeId} cannot compare the collections of ${count} products: ${describeError(error)}`,
            );
          })
          .finally(() => {
            look.isActive = false;
            if (look.dueAt.size === 0) looks.delete(shop);
          }),
      );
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
    startLooks(track);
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
