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
import { findMovedCollections, type Place } from "./moved-collections.ts";
import type { Plan } from "./plan.ts";
import { PAUSE_WHEN_THROTTLED_MS, readItem } from "./read-item.ts";
import { type RunOptions, repeat } from "./repeat.ts";
import type { ConnectApi } from "./shopify.ts";
import type { Webhook } from "./signature.ts";

/** One server reads this many items at the same time. */
const MAX_READS = 20;
/** Shopify limits the queries of each shop, and other shops must not wait for a busy one. */
const MAX_READS_OF_SHOP = 5;
/** A large collection needs a place for a long time, and the changes of products must not wait for it. */
const MAX_COLLECTIONS_OF_SHOP = 3;
/** The same for all shops together: some busy shops could else take all places. */
const MAX_COLLECTIONS = 15;
/** After a crash, a different server can read the item after this time. */
const CLAIM = "interval '5 seconds'";
const RENEW_CLAIMS_MS = 1500;
/** With the longer wait after each failure, this is about 25 minutes. */
const MAX_ATTEMPTS = 12;

/**
 * Shopify sends no webhook when a changed product goes into or out of an automated collection, so the
 * server asks for the changed collections after each change of a product. On a real store, the move
 * came 32 to 46 seconds after the change, and one time after 6. Shopify gives no promise, so the server
 * asks longer. A later move waits for the next comparison. The cost of one question is 24 points at
 * most, thus 5 % of the smallest plan of Shopify, and does not depend on the number of the products.
 */
const LOOK_TIMES = { everyMs: 5000, forMs: 120_000 };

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

/** The collections of a move that the server reads immediately can have this many pages together. */
const FREE_PAGES = 25;
/**
 * Marks the collections with a move. Many products can move one after the other, and a product can
 * move in many collections. So a collection waits for the time of its own pages and of the smaller
 * ones, and one page never waits longer than for the next comparison. This is also the longest wait
 * that a comparison gives, so a move is not later than without the questions. An active read keeps its
 * time, or the next one starts immediately after it. A failed one keeps its time for the next try.
 */
const MARK_MOVED = mark(`
  select $1, id, greatest(
    now() + greatest(0, seconds - (pages + ${FREE_PAGES}) * ${SECONDS_FOR_PAGE}) * interval '1 second',
    read_at + seconds * interval '1 second'
  )
  from (
    select id, pages, due_at, read_at, coalesce(attempts, 0) as attempts,
      least(
        sum(pages) over (order by pages, id) * ${SECONDS_FOR_PAGE},
        case when pages = 1 then ${SECONDS_BETWEEN_COMPARISONS} end
      ) as seconds
    from unnest($2::text[], $3::timestamptz[], $4::integer[]) as found (id, changed_at, pages)
    left join shopify_change on shop = $1 and item_id = id
    where updated_at is distinct from changed_at
  ) queue
  where due_at is null or (attempts = 0 and due_at > now() + seconds * interval '1 second')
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

const toColumns = (shop: string, items: FoundItem[]) => [
  shop,
  items.map(({ id }) => id),
  items.map(({ updatedAt }) => updatedAt),
  items.map(({ pages }) => pages),
];
export const markFound = (client: PoolClient, shop: string, items: FoundItem[]) =>
  client.query(MARK_FOUND, toColumns(shop, items));
export const markMoved = (database: Pool | PoolClient, shop: string, items: FoundItem[]) =>
  database.query(MARK_MOVED, toColumns(shop, items));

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

const IS_COLLECTION = "like '%/Collection/%'";
const dueOf = (type: string) => `shopify_change
  where shop = import.shop and item_id ${type} and due_at <= now()
    and (claimed_until is null or claimed_until <= now())`;
const nextOf = (type: string, active: string, places: string) => `select * from (
  select shop, item_id, marked_at,
    row_number() over (order by marked_at desc) + ${active} as turn_of_type
  from (
    select shop, item_id, marked_at from ${dueOf(type)}
    order by marked_at desc
    limit greatest(0, ${places})
    for update skip locked
  ) locked
) next_of_type`;
const READS = "coalesce(reads, 0)";
const COLLECTIONS = "coalesce(collections, 0)";
const FREE = `${MAX_READS_OF_SHOP} - ${READS}`;
/**
 * A shop with many changed products keeps one place for its first collection. Without a free place, the
 * shop would lose each turn of the collection to a different shop.
 */
const KEPT = `case when ${COLLECTIONS} = 0 and exists (select from ${dueOf(IS_COLLECTION)}) then 1 else 0 end`;
/**
 * Takes the next items and shares the places between the shops. $1 are the shops with active reads, $2
 * the numbers of these reads, and $4 how many of them are for collections. $3 is the number of free
 * places, and $5 how many of them can go to collections. The shop with the fewest active collections
 * gets the next one of these. In a shop, the newest change is first, because an import does the oldest
 * ones when there are too many.
 */
const CLAIM_NEXT = `
  with due as (
    select change.shop, change.item_id, installation.client_id, place, marked_at,
      row_number() over (
        partition by change.item_id ${IS_COLLECTION} order by turn_of_type, marked_at
      ) as turn
    from shopify_import import ${WITH_ACCESS}
    left join unnest($1::text[], $2::integer[], $4::integer[]) as active (shop, reads, collections)
      on active.shop = import.shop
    cross join lateral (
      select *, row_number() over (order by marked_at desc) + ${READS} as place
      from (
        ${nextOf(`not ${IS_COLLECTION}`, READS, `${FREE} - ${KEPT}`)}
        union all
        ${nextOf(IS_COLLECTION, COLLECTIONS, `least(${FREE}, ${MAX_COLLECTIONS_OF_SHOP} - ${COLLECTIONS}, $5)`)}
      ) due_of_shop
      order by marked_at desc
      limit ${FREE}
    ) change
    where import.plan is not null
  ), next as (
    select * from due where item_id not ${IS_COLLECTION} or turn <= $5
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

/** A shop with changed products, whose collections the server watches for some time. */
interface Watch {
  /** The last read of a product. */
  claim: Claim;
  endsAt: number;
  nextAt: number;
  /** Absent when the next question starts with the first page. */
  place: Place | undefined;
  isActive: boolean;
}

/** Reads each marked item again and saves it, until the signal stops it. */
export async function runChanges(
  { signal, log }: RunOptions,
  pool: Pool,
  catalog: Catalog,
  connectApi: ConnectApi,
  /** Shorter only in a test. */
  { everyMs, forMs } = LOOK_TIMES,
): Promise<void> {
  const active = new Set<Claim>();
  const pausedUntil = new Map<string, number>();
  /** Only in memory: the next comparison finds the moves when the server stops. */
  const watches = new Map<string, Watch>();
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
      if (isProductId(itemId)) watchCollections(claim);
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

  function watchCollections(claim: Claim) {
    const now = Date.now();
    const watch = watches.get(claim.shop);
    watches.set(
      claim.shop,
      Object.assign(watch ?? { nextAt: now + everyMs, place: undefined, isActive: false }, {
        claim,
        endsAt: now + forMs,
      }),
    );
  }

  /** Asks Shopify for one page of the changed collections, and marks those with a move. */
  async function lookForMoves(watch: Watch) {
    const { shop, clientId, storeId } = watch.claim;
    const graphql = connectApi({ clientId, shop }, signal);
    const place = watch.place ?? { since: new Date(Date.now() - forMs), after: null };
    const { moved, next } = await findMovedCollections(graphql, catalog.forStore(storeId), place);
    if (moved.length > 0) await markMoved(pool, shop, moved);
    watch.place = next;
  }

  /** Asks one question at a time for each shop. */
  function startLooks(track: (work: Promise<void>) => void) {
    const now = Date.now();
    for (const [shop, watch] of watches) {
      if (watch.isActive || watch.nextAt > now || (pausedUntil.get(shop) ?? 0) > now) continue;
      watch.isActive = true;
      watch.nextAt = now + everyMs;
      track(
        lookForMoves(watch)
          .catch((error) => {
            watch.place = undefined;
            // The next question finds the same moves. A refused one does not pause the changes.
            if (signal.aborted || watch.nextAt <= watch.endsAt) return;
            const { storeId } = watch.claim;
            log(`Store ${storeId} waits for its moved collections: ${describeError(error)}`);
          })
          .finally(() => {
            watch.isActive = false;
            if (watch.nextAt > watch.endsAt) watches.delete(shop);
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

  const countCollections = (shop?: string) =>
    [...active].filter((claim) => (!shop || claim.shop === shop) && !isProductId(claim.itemId))
      .length;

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
      [...reads.keys()].map((shop) => countCollections(shop)),
      MAX_COLLECTIONS - countCollections(),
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
