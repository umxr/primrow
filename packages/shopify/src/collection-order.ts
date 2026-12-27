import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { tryLock } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { type Graphql, ShopifyError } from "./api.ts";
import { isSortOrder, type SortOrder } from "./items.ts";
import { applyMoves, type Move, toMoves } from "./moves.ts";
import type { Plan } from "./plan.ts";
import { PAUSE_WHEN_THROTTLED_MS, type ReadItem, readItem } from "./read-item.ts";
import type { ConnectApi, Installation } from "./shopify.ts";

/** Shopify refuses more in one request. */
const MAX_MOVES = 250;
/** The members of a collection can change during a write, and then the positions are wrong. */
const MAX_WRITES = 5;
const MAX_PAUSES = 10;
const FIRST_POLL_MS = 250;
const MAX_POLL_MS = 5000;
/** The largest collection needs 1000 requests of some seconds. */
const TIMEOUT_MS = 60 * 60_000;

/** The order that the merchant wants, for a collection that has our order on Shopify. */
export interface MerchantOrder {
  sortOrder: SortOrder;
  /** Only for the manual order. */
  productIds: string[] | null;
  /**
   * The hash of the order after our first change. Null after Shopify accepted that change. Until
   * then, only a collection with this order has our change.
   */
  firstChange: Buffer | null;
}

type Database = Pool | PoolClient;

export async function readMerchantOrders(
  database: Database,
  shop: string,
  ids: string[],
): Promise<Map<string, MerchantOrder>> {
  const { rows } = await database.query<MerchantOrder & { id: string }>(
    `select collection_id as id, sort_order as "sortOrder", product_ids as "productIds",
       first_change as "firstChange"
     from shopify_collection_order
     where shop = $1 and collection_id = any($2) and sort_order is not null`,
    [shop, ids],
  );
  return new Map(rows.map(({ id, ...order }) => [id, order]));
}

const saveMerchantOrder = (
  database: Database,
  shop: string,
  id: string,
  { sortOrder, productIds, firstChange }: MerchantOrder,
) =>
  database.query(
    `insert into shopify_collection_order (shop, collection_id, sort_order, product_ids, first_change)
     values ($1, $2, $3, $4, $5)
     on conflict (shop, collection_id) do update set sort_order = excluded.sort_order,
       product_ids = excluded.product_ids, first_change = excluded.first_change`,
    [shop, id, sortOrder, productIds, firstChange],
  );

/**
 * Does not replace the order when a write changed the row after the read of `saved`, because that is
 * newer. The change on Shopify can be from the merchant, so the next check must look at Shopify.
 */
export async function updateMerchantOrder(
  database: Database,
  shop: string,
  id: string,
  saved: MerchantOrder,
  { sortOrder, productIds, firstChange }: MerchantOrder,
) {
  await database.query(
    `update shopify_collection_order set sort_order = $3, product_ids = $4, first_change = $5
     where shop = $1 and collection_id = $2 and sort_order = $6
       and product_ids is not distinct from $7 and first_change is not distinct from $8`,
    [
      ...[shop, id, sortOrder, productIds, firstChange],
      ...[saved.sortOrder, saved.productIds, saved.firstChange],
    ],
  );
  await database.query(
    `update shopify_collection_order set written = null, seen_at = clock_timestamp(),
       due_at = least(due_at, now())
     where shop = $1 and collection_id = $2`,
    [shop, id],
  );
}

export const forgetMerchantOrder = (database: Database, shop: string, id: string) =>
  database.query("delete from shopify_collection_order where shop = $1 and collection_id = $2", [
    shop,
    id,
  ]);

/** The merchant can want our order again during the restore. */
async function endOrder(database: Database, shop: string, id: string) {
  const { rowCount } = await database.query(
    "delete from shopify_collection_order where shop = $1 and collection_id = $2 and not is_wanted",
    [shop, id],
  );
  if (rowCount === 1) return;
  await database.query(
    `update shopify_collection_order set sort_order = null, product_ids = null,
       first_change = null, written = null, due_at = now()
     where shop = $1 and collection_id = $2`,
    [shop, id],
  );
}

const idsOf = ({ children }: ReadItem) => [...new Set(children.map(({ id }) => id))];

function sortOrderOf({ sortOrder = "" }: ReadItem): SortOrder {
  if (!isSortOrder(sortOrder)) throw new ShopifyError(`Unknown sort order ${sortOrder}`, 200);
  return sortOrder;
}

const hashOf = (ids: readonly string[]) => createHash("sha256").update(ids.join("\n")).digest();

/**
 * Tells if the collection has our order. We always write the manual order, so a different one is a
 * new choice of the merchant.
 */
const isOurs = (present: ReadItem, { firstChange }: MerchantOrder) =>
  sortOrderOf(present) === "MANUAL" &&
  (firstChange === null || firstChange.equals(hashOf(idsOf(present))));

/** The order of a collection that has no change of ours. */
function toMerchantOrder(present: ReadItem): MerchantOrder {
  const sortOrder = sortOrderOf(present);
  const ids = idsOf(present);
  return {
    sortOrder,
    productIds: sortOrder === "MANUAL" ? ids : null,
    firstChange: hashOf(ids),
  };
}

/**
 * Reads a collection that has our order on Shopify, but gives its products in the order of the
 * merchant. Also gives that order, because the merchant can select a different one on Shopify.
 */
export async function readInMerchantOrder(
  graphql: Graphql,
  plan: Plan,
  id: string,
  saved: MerchantOrder,
): Promise<{ item: ReadItem; order: MerchantOrder } | undefined> {
  const { sortOrder, productIds, firstChange } = saved;
  const readAsShown = () => readItem(graphql, plan, id);
  const readSorted = () => readItem(graphql, plan, id, sortOrder);
  // Only the order that shoppers see tells if Shopify did the first change.
  const present = await (firstChange ? readAsShown() : readSorted());
  if (!present) return undefined;
  if (!isOurs(present, saved)) {
    const item = firstChange ? present : await readAsShown();
    return item && { item, order: toMerchantOrder(item) };
  }
  const item = firstChange ? await readSorted() : present;
  if (!item) return undefined;
  if (!productIds) return { item, order: saved };
  // Shopify puts a new member at the end. A product that is not a member now keeps its place in the
  // list, so that no read can remove the place that the merchant gave it.
  const members = new Map(item.children.map((line) => [line.id, line]));
  const ids = [...new Set([...productIds, ...members.keys()])];
  const children = ids.flatMap((productId) => members.get(productId) ?? []);
  return { item: { ...item, children }, order: { ...saved, productIds: ids } };
}

const SET_SORT_ORDER = `mutation ($id: ID!, $sortOrder: CollectionSortOrder!) {
  change: collectionUpdate(input: { id: $id, sortOrder: $sortOrder }) { userErrors { message } }
}`;
const REORDER = `mutation ($id: ID!, $moves: [MoveInput!]!) {
  change: collectionReorderProducts(id: $id, moves: $moves) { job { id } userErrors { message } }
}`;
const READ_JOB = "query ($id: ID!) { job(id: $id) { done } }";

/** Changes one collection on Shopify. */
function createWriter(graphql: Graphql, id: string) {
  async function ask<T>(query: string, variables: object): Promise<T> {
    for (let pauses = 0; ; pauses++) {
      try {
        return await graphql<T>(query, { id, ...variables });
      } catch (error) {
        const isThrottled = error instanceof ShopifyError && error.isThrottled;
        if (!isThrottled || pauses === MAX_PAUSES) throw error;
        await sleep(PAUSE_WHEN_THROTTLED_MS);
      }
    }
  }

  async function change(query: string, variables: object) {
    type Answer = { job?: { id: string } | null; userErrors: { message: string }[] };
    const { change } = await ask<{ change: Answer }>(query, variables);
    const [refusal] = change.userErrors;
    if (refusal) throw new ShopifyError(`Shopify refused the order: ${refusal.message}`, 200);
    return change.job;
  }

  /** The positions of the next moves are only correct after the previous ones. */
  async function waitFor(job: { id: string }) {
    for (let delay = FIRST_POLL_MS; ; delay = Math.min(delay * 1.5, MAX_POLL_MS)) {
      const answer = await ask<{ job: { done: boolean } | null }>(READ_JOB, job);
      if (!answer.job || answer.job.done) return;
      await sleep(delay);
    }
  }

  return {
    setSortOrder: (sortOrder: SortOrder) => change(SET_SORT_ORDER, { sortOrder }),
    /** Shopify accepts a part of the moves, and does them after that. */
    async move(moves: Move[], onAccept?: () => Promise<void>) {
      for (let start = 0; start < moves.length; start += MAX_MOVES) {
        const job = await change(REORDER, { moves: moves.slice(start, start + MAX_MOVES) });
        if (start === 0) await onAccept?.();
        if (job) await waitFor(job);
      }
    },
  };
}

export interface CollectionOrders {
  /**
   * Gives a collection on Shopify this order. The products that are not in the list go to the end.
   * Before the first change, it saves the order of the merchant, and the import continues to use that
   * one. Gives false when a different process changes the order of this collection now.
   */
  orderCollection(
    installation: Installation,
    collectionId: string,
    productIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<boolean>;
  /** Gives a collection on Shopify the order of the merchant again. */
  restoreCollection(
    installation: Installation,
    collectionId: string,
    signal?: AbortSignal,
  ): Promise<boolean>;
}

interface Tools {
  client: PoolClient;
  /** Reads the collection in the order that shoppers see. */
  read: () => Promise<ReadItem | undefined>;
  writer: ReturnType<typeof createWriter>;
}

/**
 * Writes until Shopify has the order. Before each write, `prepare` gets the collection and the moves.
 * It makes the order manual without a change for shoppers, or gives false to stop.
 */
async function writeUntilEqual(
  { read, writer }: Tools,
  productIds: readonly string[],
  prepare: (present: ReadItem, moves: Move[]) => Promise<boolean>,
  onAccept?: () => Promise<void>,
) {
  for (let writes = 0; writes <= MAX_WRITES; writes++) {
    const present = await read();
    if (!present) return;
    const moves = toMoves(idsOf(present), productIds);
    if (!(await prepare(present, moves)) || moves.length === 0) return;
    await writer.move(moves, onAccept);
  }
  // Without a status, a later try is useful.
  throw new ShopifyError("The collection changed during each write");
}

export function createCollectionOrders(pool: Pool, connectApi: ConnectApi): CollectionOrders {
  /** While this process has the lock, no other one changes the order of the collection. */
  async function withLock(
    { shop, clientId }: Installation,
    id: string,
    signal: AbortSignal | undefined,
    work: (tools: Tools) => Promise<void>,
  ) {
    const lock = await tryLock(pool, "order", JSON.stringify([shop, id]));
    if (!lock) return false;
    try {
      const { client } = lock;
      const { rows } = await client.query<{ plan: Plan | null }>(
        "select plan from shopify_import where shop = $1",
        [shop],
      );
      const plan = rows[0]?.plan;
      if (!plan) throw new Error("The shop has no import");
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const end = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const graphql = connectApi({ shop, clientId }, end);
      const read = () => readItem(graphql, plan, id);
      await work({ client, read, writer: createWriter(graphql, id) });
      return true;
    } finally {
      await lock.release();
    }
  }

  return {
    orderCollection: (installation, id, productIds, signal) =>
      withLock(installation, id, signal, async (tools) => {
        const { client, writer } = tools;
        const { shop } = installation;
        let order: MerchantOrder;
        /** Writes the full order again, because a read can see our change before this. */
        const confirm = async () => {
          if (!order.firstChange) return;
          order = { ...order, firstChange: null };
          await saveMerchantOrder(client, shop, id, order);
        };
        const prepare = async (present: ReadItem, moves: Move[]) => {
          const saved = (await readMerchantOrders(client, shop, [id])).get(id);
          const theirs = toMerchantOrder(present);
          const isManual = theirs.sortOrder === "MANUAL";
          const isChanged =
            saved !== undefined &&
            isOurs(present, saved) &&
            !(saved.firstChange && saved.productIds?.join() === theirs.productIds?.join());
          if (isChanged) {
            order = saved;
            await confirm();
            return true;
          }
          // The change to the manual order keeps the order that shoppers see.
          const firstMoves = isManual ? moves.slice(0, MAX_MOVES) : [];
          const firstChange = hashOf(applyMoves(idsOf(present), firstMoves));
          order = { ...theirs, firstChange };
          await saveMerchantOrder(client, shop, id, order);
          if (!isManual) {
            await writer.setSortOrder("MANUAL");
            await confirm();
          }
          return true;
        };
        await writeUntilEqual(tools, productIds, prepare, confirm);
      }),

    restoreCollection: (installation, id, signal) =>
      withLock(installation, id, signal, async (tools) => {
        const { client, read, writer } = tools;
        const { shop } = installation;
        const saved = (await readMerchantOrders(client, shop, [id])).get(id);
        if (!saved) return endOrder(client, shop, id);
        const present = await read();
        if (present && isOurs(present, saved)) {
          // The restore of a first change is one request, so a crash cannot leave a part of our order.
          const order = { ...saved, firstChange: null };
          if (order.productIds) {
            await writeUntilEqual(tools, order.productIds, async (now) => isOurs(now, order));
          } else {
            await writer.setSortOrder(order.sortOrder);
          }
        }
        await endOrder(client, shop, id);
      }),
  };
}
