import {
  type Catalog,
  inTransactionOf,
  type StoreCatalog,
  type StoreId,
  tryLock,
} from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { type Graphql, NoAccessError, ShopifyError } from "./api.ts";
import { download, type Group, readGroups, readOperation, startOperation } from "./bulk.ts";
import {
  type MerchantOrder,
  readInMerchantOrder,
  readMerchantOrders,
  type SavedOrder,
  updateMerchantOrder,
} from "./collection-order.ts";
import { describeError, isAboutData } from "./errors.ts";
import { queueRegularImports } from "./import-queue.ts";
import { collectionsQuery, productsQuery, toCollection, toProduct, uniqueById } from "./items.ts";
import { ImportError, type ImportFailure, type Plan, readPlan } from "./plan.ts";
import { type RunOptions, repeat } from "./repeat.ts";
import type { ConnectApi } from "./shopify.ts";

export interface ImportCount {
  imported: number;
  /** Shoppers cannot see these items, or Primrow cannot save them. */
  skipped: number;
}

export interface ImportStatus {
  storeId: StoreId;
  /** The search index gets the products after "done". */
  state: "running" | "done" | "failed";
  /** Only a failed import has it. */
  reason?: ImportFailure;
  products: ImportCount;
  collections: ImportCount;
}

type Counts = Pick<ImportStatus, "products" | "collections">;

/** One file of Shopify after the other. */
type FileState = Counts & {
  step: "products" | "collections";
  plan: Plan;
  operationId?: string;
  /** How many times the operation was not ready. */
  polls: number;
  /** The part of the file that is in the catalog, in bytes and in lines. */
  offset: number;
  lines: number;
  /** The items of the catalog that the end of the import removes, because Primrow cannot save them. */
  lost?: number;
};

/** The database keeps it, so that a different server process can continue. */
type State =
  | (Counts & { step: "prepare" | "finish" | "done" })
  | FileState
  | (Counts & { step: "failed"; reason: ImportFailure });

const NOTHING: ImportCount = { imported: 0, skipped: 0 };
export const START: State = { step: "prepare", products: NOTHING, collections: NOTHING };
const START_OF_FILE = { polls: 0, offset: 0, lines: 0, lost: 0 };

/** The import of one shop while this process has its lock. */
interface Run {
  /** This connection has the lock. It saves all items, so a process without the lock saves nothing. */
  client: PoolClient;
  shop: string;
  id: string;
  /** It uses the same connection. */
  store: StoreCatalog;
  startedAt: Date;
  graphql: Graphql;
  signal: AbortSignal;
  log: (message: string) => void;
}

class ReplacedError extends Error {
  override name = "ReplacedError";
}

const MAX_RUNS = 2;
const FIRST_POLL_MS = 500;
const MAX_POLL_MS = 30_000;
const MAX_GROUPS = 500;
/** Each line of a variant gives one more row for each market. A search must not wait for a batch. */
const MAX_ROWS = 20_000;
/** An error that we do not know can be a fault of ours, so we do not try again without an end. */
export const MAX_ATTEMPTS_AFTER_UNKNOWN_ERROR = 10;

/**
 * One item that changed to something that Primrow cannot save must go, because its old data is wrong.
 * When many items change to that at the same time, the cause is probably a fault of ours.
 */
const losesMany = ({ lost = 0 }: FileState, items: number) => lost > Math.max(1, items / 100);
/** The import removes all other items at the end, so a fault must not empty the catalog. */
const unusableFile = () => new ImportError("unusable_file", "The file is not usable");

/** The wait is always about one sixth of the time that the operation already took. */
const pollDelay = (polls: number) => Math.min(FIRST_POLL_MS * 1.2 ** polls, MAX_POLL_MS);

/** Gives undefined for an error that can disappear without an action. */
function failureOf(error: unknown): ImportFailure | undefined {
  if (error instanceof NoAccessError) return "no_access";
  if (error instanceof ImportError) return error.reason;
  if (!(error instanceof ShopifyError) || error.isTransient) return undefined;
  return error.codes.includes("ACCESS_DENIED") ? "access_denied" : "shopify_refused";
}

const IS_ACTIVE = "shop = $1 and run_id = $2 and next_attempt_at is not null";

/** An import that ended can only start again with a new ID. */
const replacedError = () => new ReplacedError("The import ended, or a new one replaced it");

/**
 * Each transaction that changes items of a shop first locks this row, so that the refresh of an
 * item is complete before or after a batch. All transactions lock in this order: this row, the
 * store, its items, the changes.
 */
async function lockRun({ client, shop, id }: Run) {
  const { rowCount } = await client.query(
    `select from shopify_import where ${IS_ACTIVE} for no key update`,
    [shop, id],
  );
  if (rowCount === 0) throw replacedError();
}

async function update(
  database: Pool | PoolClient,
  { shop, id }: Run,
  changes: string,
  ...parameters: unknown[]
): Promise<{ attempts: number }> {
  const { rows } = await database.query<{ attempts: number }>(
    `update shopify_import set ${changes} where ${IS_ACTIVE} returning attempts`,
    [shop, id, ...parameters],
  );
  if (!rows[0]) throw replacedError();
  return rows[0];
}

/** The plan has its own column, because it must stay after the import. */
const withoutPlan = (state: State) => ({ ...state, plan: undefined });

const saveProgress = (run: Run, state: State) =>
  update(
    run.client,
    run,
    "state = $3, attempts = 0, next_attempt_at = clock_timestamp()",
    withoutPlan(state),
  );

/** Keeps the number of failures, because a wait is not progress. */
const waitForOperation = (run: Run, state: FileState) =>
  update(
    run.client,
    run,
    "state = $3, next_attempt_at = clock_timestamp() + $4 * interval '1 millisecond'",
    withoutPlan(state),
    pollDelay(state.polls),
  );

/** The wait starts at 1 second and doubles to 4 minutes. */
const tryLater = (database: Pool | PoolClient, run: Run, state?: State) =>
  update(
    database,
    run,
    `state = coalesce($3, state), attempts = attempts + 1,
     next_attempt_at = clock_timestamp() + power(2, least(attempts, 8)) * interval '1 second'`,
    state && withoutPlan(state),
  );

/** The settings of this import can be new, and then all other data is from before them. */
const fail = (database: Pool | PoolClient, run: Run, reason: ImportFailure) =>
  update(
    database,
    run,
    `next_attempt_at = null,
     next_import_at = least(next_import_at, clock_timestamp() + interval '1 hour'),
     state = jsonb_build_object(
       'step', 'failed', 'reason', $3::text,
       'products', state->'products', 'collections', state->'collections')`,
    reason,
  );

async function prepare(run: Run, { products, collections }: State): Promise<State> {
  const plan = await readPlan(run.graphql, run.log);
  const next: State = { step: "products", plan, products, collections, ...START_OF_FILE };
  await inTransactionOf(run.client, async () => {
    await lockRun(run);
    const markets = plan.markets.map(({ country: _, ...market }) => market);
    await run.store.changeDefaultLocale(plan.locale);
    await run.store.saveMarkets(markets, plan.backupCountry);
    await update(run.client, run, "plan = $3", plan);
    await saveProgress(run, next);
  });
  return next;
}

/** Gives the number of items that it saved. The others are not for shoppers. */
async function saveItems({ store }: Run, { step, plan }: FileState, groups: Group[]) {
  if (step === "products") {
    await store.saveProducts(groups.map((group) => toProduct(group, plan)));
    return groups.length;
  }
  const collections = groups.flatMap((group) => toCollection(group, plan) ?? []);
  await store.saveCollections(collections);
  return collections.length;
}

/**
 * Gives the items that a refresh read after the start of the bulk query. The file can have older
 * data for them, also when the refresh removed the item.
 */
async function findRefreshed({ client, shop }: Run, groups: Group[]): Promise<Set<string>> {
  const { rows } = await client.query<{ id: string }>(
    `select item_id as id from shopify_change join shopify_import using (shop)
     where shop = $1 and item_id = any($2) and read_at >= reads_since`,
    [shop, groups.map(({ id }) => id)],
  );
  return new Set(rows.map(({ id }) => id));
}

async function isInCatalog({ store }: Run, { step }: FileState, id: string) {
  if (step === "collections") return (await store.readCollectionForMerchant(id)) !== undefined;
  return (await store.readProductsForMerchant([id])).length > 0;
}

/**
 * The file has the collections in the order that shoppers see, and that order can be ours. Reads
 * these collections again, and gives them with the order of the merchant.
 */
async function readOrdered(
  { client, shop, graphql }: Run,
  { step, plan }: FileState,
  all: Group[],
) {
  const orders = new Map<string, { saved: SavedOrder; order: MerchantOrder }>();
  if (step === "products") return { groups: all, orders };
  const ids = all.map(({ id }) => id);
  const groups = [...all];
  for (const [id, saved] of await readMerchantOrders(client, shop, ids)) {
    const found = await readInMerchantOrder(graphql, plan, id, saved);
    // Shopify sends a webhook for a collection that is not there now.
    if (!found) continue;
    orders.set(id, { saved, order: found.order });
    groups.forEach((group, index) => {
      if (group.id === id) groups[index] = { ...group, ...found.item };
    });
  }
  return { groups, orders };
}

/**
 * Saves the items together with the position in the file, so that a crash cannot separate them.
 * When the database refuses an item, two smaller batches find it, and the import continues.
 */
async function saveBatch(run: Run, state: FileState, all: Group[]): Promise<FileState> {
  const { groups, orders } = await readOrdered(run, state, all);
  const after = (imported: number, skipped: number): FileState => ({
    ...state,
    offset: all.at(-1)?.end ?? state.offset,
    lines: all.reduce((lines, { children }) => lines + 1 + children.length, state.lines),
    [state.step]: {
      imported: state[state.step].imported + imported,
      skipped: state[state.step].skipped + skipped,
    },
  });
  try {
    return await inTransactionOf(run.client, async () => {
      await lockRun(run);
      const refreshed = await findRefreshed(run, groups);
      const groupsToSave = uniqueById(groups).filter(({ id }) => !refreshed.has(id));
      const saved = await saveItems(run, state, groupsToSave);
      for (const { id } of groupsToSave) {
        const found = orders.get(id);
        if (found) await updateMerchantOrder(run.client, run.shop, id, found.saved, found.order);
      }
      const next = after(refreshed.size + saved, groupsToSave.length - saved);
      await saveProgress(run, next);
      return next;
    });
  } catch (error) {
    if (!isAboutData(error)) throw error;
    if (all.length > 1) {
      const middle = Math.floor(all.length / 2);
      const next = await saveBatch(run, state, all.slice(0, middle));
      return saveBatch(run, next, all.slice(middle));
    }
    const id = all[0]?.id ?? "";
    run.log(`skips ${id}: ${describeError(error)}`);
    const { lost = 0 } = state;
    const next = { ...after(0, 1), lost: (await isInCatalog(run, state, id)) ? lost + 1 : lost };
    await saveProgress(run, next);
    return next;
  }
}

async function saveFile(
  run: Run,
  state: FileState,
  { url, lines }: { url: string; lines: number },
): Promise<FileState> {
  const rowsOfLine = 1 + state.plan.markets.length;
  let saved = state;
  let batch: Group[] = [];
  let rows = 0;
  let failure: ShopifyError | undefined;
  try {
    for await (const group of readGroups(download(url, state.offset, run.signal), state.offset)) {
      batch.push(group);
      rows += (1 + group.children.length) * rowsOfLine;
      if (batch.length < MAX_GROUPS && rows < MAX_ROWS) continue;
      saved = await saveBatch(run, saved, batch);
      // The search for each bad item is slow. A file never has more items than lines.
      if (losesMany(saved, lines)) throw unusableFile();
      batch = [];
      rows = 0;
    }
  } catch (error) {
    // Without a save of the last items, a connection that always breaks early makes no progress.
    if (!(error instanceof ShopifyError) || run.signal.aborted) throw error;
    failure = error;
  }
  if (batch.length > 0) saved = await saveBatch(run, saved, batch);
  if (failure) throw failure;
  return saved;
}

/** Gives undefined when the file is not ready. */
async function importFile(run: Run, state: FileState): Promise<State | undefined> {
  const { step, plan, operationId, ...counts } = state;
  if (!operationId) {
    const query = step === "products" ? productsQuery(plan) : collectionsQuery(plan);
    await update(run.client, run, "reads_since = clock_timestamp()");
    const id = await startOperation(run.graphql, query).catch((error) => {
      const isDenied = error instanceof ShopifyError && error.codes.includes("ACCESS_DENIED");
      throw isDenied
        ? new ImportError("bulk_access_denied", "The app has no access to bulk queries")
        : error;
    });
    await waitForOperation(run, { ...state, operationId: id });
    return undefined;
  }

  const operation = await readOperation(run.graphql, operationId);
  if (operation.state === "running") {
    await waitForOperation(run, { ...state, polls: state.polls + 1 });
    return undefined;
  }
  if (operation.state === "failed") {
    if (operation.code === "ACCESS_DENIED") {
      throw new ImportError("access_denied", "The app has no access to a field of the query");
    }
    run.log(`starts a new bulk query: ${operation.code}`);
    await tryLater(run.client, run, { ...counts, step, plan, ...START_OF_FILE, [step]: NOTHING });
    return undefined;
  }

  const { url, lines } = operation;
  const saved = url && state.lines < lines ? await saveFile(run, state, { url, lines }) : state;
  const { products, collections } = saved;
  const { imported, skipped } = saved[step];
  const isRefused =
    (products.imported === 0 && products.skipped > 0) || losesMany(saved, imported + skipped);
  if (saved.lines !== lines || isRefused) throw unusableFile();
  const next: State =
    step === "products"
      ? { step: "collections", plan, products, collections, ...START_OF_FILE }
      : { step: "finish", products, collections };
  await inTransactionOf(run.client, async () => {
    await lockRun(run);
    if (step === "products") await run.store.completeMarkets();
    await saveProgress(run, next);
  });
  return next;
}

async function finish(run: Run, { products, collections }: State): Promise<undefined> {
  // The settings can change during a long import. All items are in the catalog now, so a failure here
  // must not make the import fail. The next comparison reads the settings again.
  const plan = await readPlan(run.graphql, () => {}).catch(() => null);
  await inTransactionOf(run.client, async () => {
    await lockRun(run);
    // The refresh of an item also saves it, so only an item that is not on Shopify is old.
    await run.store.removeNotSavedSince(run.startedAt);
    await run.client.query(
      "delete from shopify_change where shop = $1 and due_at is not null and marked_at < $2",
      [run.shop, run.startedAt],
    );
    // The catalog now has each change from before the start, also of an item that nobody could read.
    await run.client.query(
      `update shopify_change set unread_since = case when marked_at >= $2 then $2::timestamptz end
       where shop = $1 and unread_since is not null and least(unread_since, marked_at) < $2`,
      [run.shop, run.startedAt],
    );
    const done: State = { step: "done", products, collections };
    await update(
      run.client,
      run,
      `state = $3, next_attempt_at = null, compare_since = started_at,
       compared_at = clock_timestamp(),
       next_comparison_at = clock_timestamp()
         + case when plan <> $4 then interval '0' else interval '5 minutes' end`,
      done,
      plan,
    );
  });
  const describe = ({ imported, skipped }: ImportCount) => `${imported} (${skipped} skipped)`;
  run.log(`is done: products ${describe(products)}, collections ${describe(collections)}`);
}

/** Each step saves its result, so that the next one can run in a different process. */
async function advance(run: Run, first: State): Promise<void> {
  let state: State | undefined = first;
  while (state) {
    run.signal.throwIfAborted();
    switch (state.step) {
      case "prepare":
        state = await prepare(run, state);
        break;
      case "products":
      case "collections":
        state = await importFile(run, state);
        break;
      case "finish":
        state = await finish(run, state);
        break;
      default:
        return;
    }
  }
}

export interface Imports {
  /** Gives undefined for a shop without an import. */
  readStatus(shop: string): Promise<ImportStatus | undefined>;
  /** Does the imports, and starts the regular ones. */
  run(options: RunOptions): Promise<void>;
}

export function createImports(pool: Pool, catalog: Catalog, connectApi: ConnectApi): Imports {
  /** Works until the import ends or must wait. */
  async function work(
    client: PoolClient,
    shop: string,
    signal: AbortSignal,
    log: (message: string) => void,
  ) {
    const { rows } = await client.query<{
      id: string;
      clientId: string;
      startedAt: Date;
      state: State;
      plan: Plan | null;
      storeId: StoreId;
    }>(
      `select run_id as id, client_id as "clientId", started_at as "startedAt", state, plan,
         store_id as "storeId"
       from shopify_import join shopify_shop on domain = shop
       where shop = $1 and next_attempt_at <= clock_timestamp()`,
      [shop],
    );
    const [job] = rows;
    if (!job) return;
    const { state, plan, clientId, storeId, ...rest } = job;
    const run: Run = {
      ...rest,
      client,
      shop,
      signal,
      store: catalog.forStore(storeId, client),
      graphql: connectApi({ clientId, shop }, signal),
      log: (message) => log(`The import of store ${storeId} ${message}`),
    };
    try {
      await advance(run, Object.assign(state, plan && { plan }));
    } catch (error) {
      if (signal.aborted || error instanceof ReplacedError) return;
      await stopAfter(run, error);
    }
  }

  /** The connection with the lock can be the cause of the error, so this uses a different one. */
  async function stopAfter(run: Run, error: unknown) {
    let reason = failureOf(error);
    if (!reason) {
      const { attempts } = await tryLater(pool, run);
      run.log(`tries again later, after failure ${attempts}: ${describeError(error)}`);
      if (error instanceof ShopifyError || attempts < MAX_ATTEMPTS_AFTER_UNKNOWN_ERROR) return;
      reason = "unexpected_error";
    }
    await fail(pool, run, reason);
    run.log(`failed with ${reason}: ${describeError(error)}`);
  }

  return {
    async readStatus(shop) {
      const { rows } = await pool.query<{ state: State; storeId: StoreId }>(
        `select state, store_id as "storeId" from shopify_import join shopify_shop on domain = shop
         where shop = $1`,
        [shop],
      );
      if (!rows[0]) return undefined;
      const { state, storeId } = rows[0];
      const { products, collections } = state;
      if (state.step === "failed") {
        return { storeId, state: "failed", reason: state.reason, products, collections };
      }
      return { storeId, state: state.step === "done" ? "done" : "running", products, collections };
    },

    async run({ signal, log }) {
      const active = new Set<string>();
      await repeat({ signal, log }, "imports", async (track) => {
        await queueRegularImports(pool);
        const { rows } = await pool.query<{ shop: string }>(
          `select shop from shopify_import where next_attempt_at <= clock_timestamp()
           order by next_attempt_at`,
        );
        for (const { shop } of rows) {
          if (active.size >= MAX_RUNS || signal.aborted) return;
          if (active.has(shop)) continue;
          const lock = await tryLock(pool, "import", shop);
          if (!lock) continue;
          active.add(shop);
          track(
            work(lock.client, shop, signal, log)
              .finally(lock.release)
              .finally(() => active.delete(shop)),
          );
        }
      });
    },
  };
}
