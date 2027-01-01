import { setTimeout as sleep } from "node:timers/promises";
import { IS_STOPPED, tryLock } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { type Graphql, NoAccessError, ShopifyError } from "./api.ts";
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
/** After this time, a change without an answer cannot arrive. A request ends after 30 seconds. */
export const MAX_DELAY_S = 600;
const USER_ERROR = "USER_ERROR";
const REFUSED_CODES = ["THROTTLED", "ACCESS_DENIED", USER_ERROR];
const REFUSED_STATUS = [401, 403, 429];

/** The order that the merchant wants, for a collection that has our order on Shopify. */
export interface MerchantOrder {
  sortOrder: SortOrder;
  /** Only for the manual order. */
  productIds: string[] | null;
  /**
   * The products in the order after our first change. Null after Shopify accepted that change, and
   * empty when the collection has no change of ours.
   */
  firstChange: string[] | null;
}

export interface SavedOrder extends MerchantOrder {
  /** We sent the first change, and Shopify did not answer. */
  isSent: boolean;
  /** Shopify can still do that change. */
  isPending: boolean;
  revision: string;
}

type Database = Pool | PoolClient;

export async function readMerchantOrders(
  database: Database,
  shop: string,
  ids: string[],
): Promise<Map<string, SavedOrder>> {
  const { rows } = await database.query<SavedOrder & { id: string }>(
    `select collection_id as id, sort_order as "sortOrder", product_ids as "productIds",
       first_change as "firstChange", revision, sent_at is not null as "isSent",
       coalesce(sent_at > now() - ${MAX_DELAY_S} * interval '1 second', false) as "isPending"
     from shopify_collection_order
     where shop = $1 and collection_id = any($2) and sort_order is not null`,
    [shop, ids],
  );
  return new Map(rows.map(({ id, ...order }) => [id, order]));
}

/** Saves the order of the merchant before our first change. */
const saveMerchantOrder = (
  database: Database,
  shop: string,
  id: string,
  { sortOrder, productIds, firstChange }: MerchantOrder,
) =>
  database.query(
    `update shopify_collection_order set sort_order = $3, product_ids = $4, first_change = $5,
       sent_at = now(), revision = gen_random_uuid()
     where shop = $1 and collection_id = $2`,
    [shop, id, sortOrder, productIds, firstChange],
  );

/** Shopify accepted or refused our first change, so it is not pending now. */
const endFirstChange = (database: Database, shop: string, id: string, isAccepted: boolean) =>
  database.query(
    `update shopify_collection_order
     set first_change = $3, sent_at = null, revision = gen_random_uuid()
     where shop = $1 and collection_id = $2`,
    [shop, id, isAccepted ? null : []],
  );

/**
 * Does not replace the order when a write changed the row after the read of `saved`, because that is
 * newer. The change on Shopify can be from the merchant, so the next check must look at Shopify.
 */
export async function updateMerchantOrder(
  database: Database,
  shop: string,
  id: string,
  saved: SavedOrder,
  order: MerchantOrder,
) {
  await database.query(
    `update shopify_collection_order set written = null, seen_at = clock_timestamp(),
       due_at = least(due_at, now())
     where shop = $1 and collection_id = $2`,
    [shop, id],
  );
  if (order === saved) return;
  const { sortOrder, productIds, firstChange } = order;
  await database.query(
    `update shopify_collection_order set sort_order = $3, product_ids = $4, first_change = $5,
       sent_at = null, revision = gen_random_uuid()
     where shop = $1 and collection_id = $2 and revision = $6`,
    [shop, id, sortOrder, productIds, firstChange, saved.revision],
  );
}

export const forgetMerchantOrder = (database: Database, shop: string, id: string) =>
  database.query("delete from shopify_collection_order where shop = $1 and collection_id = $2", [
    shop,
    id,
  ]);

/**
 * The end of our order removes the row only with the lock, so the row stays during a write. A write
 * also continues after a stop of the store, because half of an order is worse than an old one.
 */
async function isWanted(database: Database, shop: string, id: string) {
  const { rowCount } = await database.query(
    `select from shopify_collection_order join shopify_shop on domain = shop
     join store on store.id = store_id
     where shop = $1 and collection_id = $2 and is_wanted and not ${IS_STOPPED}`,
    [shop, id],
  );
  return rowCount === 1;
}

/** The merchant can want our order again during the restore. */
async function endOrder(database: Database, shop: string, id: string) {
  const { rowCount } = await database.query(
    "delete from shopify_collection_order where shop = $1 and collection_id = $2 and not is_wanted",
    [shop, id],
  );
  if (rowCount === 1) return;
  await database.query(
    `update shopify_collection_order set sort_order = null, product_ids = null,
       first_change = null, sent_at = null, written = null, due_at = now()
     where shop = $1 and collection_id = $2`,
    [shop, id],
  );
}

const idsOf = ({ children }: ReadItem) => [...new Set(children.map(({ id }) => id))];

function sortOrderOf({ sortOrder = "" }: ReadItem): SortOrder {
  if (!isSortOrder(sortOrder)) throw new ShopifyError(`Unknown sort order ${sortOrder}`, 200);
  return sortOrder;
}

/** Compares only the common products, because the members of a collection can change. */
function haveSameOrder(some: readonly string[], others: readonly string[]) {
  const [left, right] = [new Set(some), new Set(others)];
  const common = others.filter((id) => left.has(id));
  return some.filter((id) => right.has(id)).every((id, index) => id === common[index]);
}

/**
 * Tells whose order the collection has. We always write the manual order, so a different one is a
 * new choice of the merchant. It is not sure while Shopify can still do our first change.
 */
function ownerOf(present: ReadItem, saved: SavedOrder): "us" | "merchant" | "not sure" {
  const { productIds, firstChange, isSent, isPending } = saved;
  const isManual = sortOrderOf(present) === "MANUAL";
  if (!firstChange) return isManual ? "us" : "merchant";
  const ids = idsOf(present);
  // With less than two common products, each order is the same. The saved one is then correct.
  const isUnchanged = productIds !== null && haveSameOrder(ids, productIds);
  if (isManual && isSent && !isUnchanged && haveSameOrder(ids, firstChange)) return "us";
  return isPending ? "not sure" : "merchant";
}

/** The order of a collection that has no change of ours. */
function toMerchantOrder(present: ReadItem): MerchantOrder {
  const sortOrder = sortOrderOf(present);
  return { sortOrder, productIds: sortOrder === "MANUAL" ? idsOf(present) : null, firstChange: [] };
}

/**
 * Reads a collection that has our order on Shopify, but gives its products in the order of the
 * merchant. Also gives that order, because the merchant can select a different one on Shopify.
 */
export async function readInMerchantOrder(
  graphql: Graphql,
  plan: Plan,
  id: string,
  saved: SavedOrder,
): Promise<{ item: ReadItem; order: MerchantOrder } | undefined> {
  const { sortOrder, productIds, firstChange } = saved;
  const readAsShown = () => readItem(graphql, plan, id);
  const readSorted = () => readItem(graphql, plan, id, sortOrder);
  // Only the order that shoppers see tells if Shopify did the first change.
  const present = await (firstChange ? readAsShown() : readSorted());
  if (!present) return undefined;
  const owner = ownerOf(present, saved);
  if (owner === "not sure") return { item: present, order: saved };
  if (owner === "merchant") {
    const item = firstChange ? present : await readAsShown();
    return item && { item, order: toMerchantOrder(item) };
  }
  const item = firstChange ? await readSorted() : present;
  if (!item) return undefined;
  if (!productIds) return { item, order: { sortOrder, productIds, firstChange: null } };
  // Shopify puts a new member at the end. A product that is not a member now keeps its place in the
  // list, so that no read can remove the place that the merchant gave it.
  const members = new Map(item.children.map((line) => [line.id, line]));
  const ids = [...new Set([...productIds, ...members.keys()])];
  const children = ids.flatMap((productId) => members.get(productId) ?? []);
  return { item: { ...item, children }, order: { sortOrder, productIds: ids, firstChange: null } };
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
    if (refusal) {
      const message = `Shopify refused the order: ${refusal.message}`;
      throw new ShopifyError(message, 200, undefined, [USER_ERROR]);
    }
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
    /** Gives a job, because Shopify first accepts the moves and does them after that. */
    move: (moves: Move[]) => change(REORDER, { moves }),
    waitFor,
  };
}

export interface CollectionOrders {
  /**
   * Gives a collection on Shopify this order. The products that are not in the list go to the end.
   * Before the first change, it saves the order of the merchant, and the import continues to use that
   * one. Gives false when a different process changes the order of this collection now, when the
   * merchant does not want our order, or when the operator stopped the store.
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
 * Only these answers prove that Shopify did nothing. After each other error, the change can still
 * arrive.
 */
export const isRefusal = (error: unknown) =>
  error instanceof NoAccessError ||
  (error instanceof ShopifyError &&
    (REFUSED_STATUS.includes(error.status ?? 0) ||
      (error.codes.length > 0 && error.codes.every((code) => REFUSED_CODES.includes(code)))));

/** An error without a status, because a later try is useful. */
const notSure = () => new ShopifyError("The last change has no answer, so the order is not sure");

/**
 * Writes until Shopify has the order. Before each write, `prepare` gets the collection and the moves.
 * It makes the order manual without a change for shoppers, or gives false to stop. `send` gets the
 * request with the first moves of each write.
 */
async function writeUntilEqual(
  { read, writer }: Tools,
  productIds: readonly string[],
  prepare: (present: ReadItem, moves: Move[]) => Promise<boolean>,
  send = <T>(request: () => Promise<T>) => request(),
) {
  for (let writes = 0; writes <= MAX_WRITES; writes++) {
    const present = await read();
    if (!present) return;
    const moves = toMoves(idsOf(present), productIds);
    if (!(await prepare(present, moves)) || moves.length === 0) return;
    for (let start = 0; start < moves.length; start += MAX_MOVES) {
      const request = () => writer.move(moves.slice(start, start + MAX_MOVES));
      const job = await (start === 0 ? send(request) : request());
      if (job) await writer.waitFor(job);
    }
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
    work: (tools: Tools) => Promise<boolean>,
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
      return await work({ client, read, writer: createWriter(graphql, id) });
    } finally {
      await lock.release();
    }
  }

  return {
    orderCollection: (installation, id, productIds, signal) =>
      withLock(installation, id, signal, async (tools) => {
        const { client, writer } = tools;
        const { shop } = installation;
        // The merchant can turn our order off, or the operator stop the store, while the caller
        // calculates it.
        if (!(await isWanted(client, shop, id))) return false;
        let isFirst = false;
        /** The first change is the one that takes the order of the merchant away. */
        async function send<T>(request: () => Promise<T>): Promise<T> {
          if (!isFirst) return request();
          try {
            const answer = await request();
            await endFirstChange(client, shop, id, true);
            isFirst = false;
            return answer;
          } catch (error) {
            if (isRefusal(error)) await endFirstChange(client, shop, id, false);
            throw error;
          }
        }
        const prepare = async (present: ReadItem, moves: Move[]) => {
          const saved = (await readMerchantOrders(client, shop, [id])).get(id);
          const owner = saved ? ownerOf(present, saved) : "merchant";
          if (owner === "not sure") throw notSure();
          if (owner === "us") {
            await endFirstChange(client, shop, id, true);
            return true;
          }
          const order = toMerchantOrder(present);
          const isManual = order.sortOrder === "MANUAL";
          // The change to the manual order keeps the order that shoppers see.
          const firstMoves = isManual ? moves.slice(0, MAX_MOVES) : [];
          const firstChange = applyMoves(idsOf(present), firstMoves);
          await saveMerchantOrder(client, shop, id, { ...order, firstChange });
          isFirst = true;
          if (!isManual) await send(() => writer.setSortOrder("MANUAL"));
          else if (moves.length === 0) await endFirstChange(client, shop, id, false);
          return true;
        };
        await writeUntilEqual(tools, productIds, prepare, send);
        return true;
      }),

    restoreCollection: (installation, id, signal) =>
      withLock(installation, id, signal, async (tools) => {
        const { client, read, writer } = tools;
        const { shop } = installation;
        const saved = (await readMerchantOrders(client, shop, [id])).get(id);
        const present = saved && (await read());
        const owner = present && ownerOf(present, saved);
        if (owner === "not sure") throw notSure();
        if (saved && owner === "us") {
          // After a crash, the collection can have a part of each order. That is also ours.
          await endFirstChange(client, shop, id, true);
          if (saved.productIds) {
            const isManual = async (now: ReadItem) => sortOrderOf(now) === "MANUAL";
            await writeUntilEqual(tools, saved.productIds, isManual);
          } else {
            await writer.setSortOrder(saved.sortOrder);
          }
        }
        await endOrder(client, shop, id);
        return true;
      }),
  };
}
