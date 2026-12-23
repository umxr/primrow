import { setTimeout as sleep } from "node:timers/promises";
import { type Catalog, inTransactionOf, type StoreCatalog, type StoreId } from "@primrow/core";
import type { Pool, PoolClient } from "pg";
import { type Graphql, NoAccessError, ShopifyError } from "./api.ts";
import { download, type Group, readGroups, readOperation, startOperation } from "./bulk.ts";
import { collectionsQuery, productsQuery, toCollection, toProduct, uniqueById } from "./items.ts";
import { ImportError, type ImportFailure, type Plan, readPlan } from "./plan.ts";
import type { Installation, Shopify } from "./shopify.ts";

export interface ImportCount {
  imported: number;
  /** Shoppers cannot see these items, or Primrow cannot save them. */
  skipped: number;
}

export interface ImportStatus {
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
};

/** The database keeps it, so that a different server process can continue. */
type State =
  | (Counts & { step: "prepare" | "finish" | "done" })
  | FileState
  | (Counts & { step: "failed"; reason: ImportFailure });

const NOTHING: ImportCount = { imported: 0, skipped: 0 };
const START: State = { step: "prepare", products: NOTHING, collections: NOTHING };
const START_OF_FILE = { polls: 0, offset: 0, lines: 0 };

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
const LOOK_FOR_WORK_MS = 500;
const PAUSE_AFTER_ERROR_MS = 5000;
const GRAPHQL_TIMEOUT_MS = 30_000;
const MAX_POLL_MS = 30_000;
const MAX_GROUPS = 500;
/** Each line of a variant gives one more row for each market. A search must not wait for a batch. */
const MAX_ROWS = 20_000;
/** An error that we do not know can be a fault of ours, so we do not try again without an end. */
const MAX_ATTEMPTS_AFTER_UNKNOWN_ERROR = 10;

/** The wait is always about one sixth of the time that the operation already took. */
const pollDelay = (polls: number) => Math.min(LOOK_FOR_WORK_MS * 1.2 ** polls, MAX_POLL_MS);

/** The clock runs after the wait for a last batch of the previous run, so that this batch is old. */
const QUEUE = `
  insert into shopify_import (shop, client_id, run_id, started_at, attempts, next_attempt_at, state)
  values ($1, $2, gen_random_uuid(), clock_timestamp(), 0, clock_timestamp(), $3)
  on conflict (shop) do update set
    client_id = excluded.client_id,
    run_id = excluded.run_id,
    started_at = clock_timestamp(),
    attempts = 0,
    next_attempt_at = clock_timestamp(),
    state = excluded.state`;

/** The messages of PostgreSQL, which have a code, and of JSON.parse can contain data of a merchant. */
const describeError = (error: unknown): string => {
  const { code, name, message } = error as Error & { code?: string };
  return code ?? (error instanceof SyntaxError ? name : message);
};

/**
 * PostgreSQL refused a value (classes 22 and 23) or its size (54), or the item does not have the
 * shape that we know.
 */
const isAboutData = (error: unknown) =>
  error instanceof TypeError || /^(22|23|54)/.test((error as { code?: string }).code ?? "");

/** Gives undefined for an error that can disappear without an action. */
function failureOf(error: unknown): ImportFailure | undefined {
  if (error instanceof NoAccessError) return "no_access";
  if (error instanceof ImportError) return error.reason;
  if (!(error instanceof ShopifyError) || error.isTransient) return undefined;
  return error.codes.includes("ACCESS_DENIED") ? "access_denied" : "shopify_refused";
}

/** An import that ended can only start again with a new ID. */
async function update(
  database: Pool | PoolClient,
  { shop, id }: Run,
  changes: string,
  ...parameters: unknown[]
): Promise<{ attempts: number }> {
  const { rows } = await database.query<{ attempts: number }>(
    `update shopify_import set ${changes}
     where shop = $1 and run_id = $2 and next_attempt_at is not null
     returning attempts`,
    [shop, id, ...parameters],
  );
  if (!rows[0]) throw new ReplacedError("The import ended, or a new one replaced it");
  return rows[0];
}

const saveProgress = (run: Run, state: State) =>
  update(run.client, run, "state = $3, attempts = 0, next_attempt_at = clock_timestamp()", state);

/** Keeps the number of failures, because a wait is not progress. */
const waitForOperation = (run: Run, state: FileState) =>
  update(
    run.client,
    run,
    "state = $3, next_attempt_at = clock_timestamp() + $4 * interval '1 millisecond'",
    state,
    pollDelay(state.polls),
  );

/** The wait starts at 1 second and doubles to 4 minutes. */
const tryLater = (database: Pool | PoolClient, run: Run, state?: State) =>
  update(
    database,
    run,
    `state = coalesce($3, state), attempts = attempts + 1,
     next_attempt_at = clock_timestamp() + power(2, least(attempts, 8)) * interval '1 second'`,
    state,
  );

const fail = (database: Pool | PoolClient, run: Run, reason: ImportFailure) =>
  update(
    database,
    run,
    `next_attempt_at = null, state = jsonb_build_object(
       'step', 'failed', 'reason', $3::text,
       'products', state->'products', 'collections', state->'collections')`,
    reason,
  );

async function prepare(run: Run, { products, collections }: State): Promise<State> {
  const plan = await readPlan(run.graphql, run.log);
  const next: State = { step: "products", plan, products, collections, ...START_OF_FILE };
  await inTransactionOf(run.client, async () => {
    for (const { id, currency } of plan.markets) await run.store.saveMarket({ id, currency });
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
 * Saves the items together with the position in the file, so that a crash cannot separate them.
 * When the database refuses an item, two smaller batches find it, and the import continues.
 */
async function saveBatch(run: Run, state: FileState, groups: Group[]): Promise<FileState> {
  const after = (imported: number, skipped: number): FileState => ({
    ...state,
    offset: groups.at(-1)?.end ?? state.offset,
    lines: groups.reduce((lines, { children }) => lines + 1 + children.length, state.lines),
    [state.step]: {
      imported: state[state.step].imported + imported,
      skipped: state[state.step].skipped + skipped,
    },
  });
  try {
    return await inTransactionOf(run.client, async () => {
      const unique = uniqueById(groups);
      const imported = await saveItems(run, state, unique);
      const next = after(imported, unique.length - imported);
      await saveProgress(run, next);
      return next;
    });
  } catch (error) {
    if (!isAboutData(error)) throw error;
    if (groups.length > 1) {
      const middle = Math.floor(groups.length / 2);
      const next = await saveBatch(run, state, groups.slice(0, middle));
      return saveBatch(run, next, groups.slice(middle));
    }
    run.log(`skips ${groups[0]?.id}: ${describeError(error)}`);
    const next = after(0, 1);
    await saveProgress(run, next);
    return next;
  }
}

async function saveFile(run: Run, state: FileState, url: string): Promise<FileState> {
  const rowsOfLine = 1 + state.plan.markets.length;
  let saved = state;
  let batch: Group[] = [];
  let rows = 0;
  for await (const group of readGroups(download(url, state.offset, run.signal), state.offset)) {
    batch.push(group);
    rows += (1 + group.children.length) * rowsOfLine;
    if (batch.length < MAX_GROUPS && rows < MAX_ROWS) continue;
    saved = await saveBatch(run, saved, batch);
    batch = [];
    rows = 0;
  }
  return batch.length > 0 ? saveBatch(run, saved, batch) : saved;
}

/** Gives undefined when the file is not ready. */
async function importFile(run: Run, state: FileState): Promise<State | undefined> {
  const { step, plan, operationId, ...counts } = state;
  if (!operationId) {
    const query = step === "products" ? productsQuery(plan) : collectionsQuery(plan);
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
  const saved = url && state.lines < lines ? await saveFile(run, state, url) : state;
  const { products, collections } = saved;
  const isRefused = products.imported === 0 && products.skipped > 0;
  // The import removes all other items at the end, so a fault here must not empty the catalog.
  if (saved.lines !== lines || isRefused) {
    throw new ImportError("unusable_file", "The file is not usable");
  }
  const next: State =
    step === "products"
      ? { step: "collections", plan, products, collections, ...START_OF_FILE }
      : { step: "finish", products, collections };
  await saveProgress(run, next);
  return next;
}

async function finish(run: Run, { products, collections }: State): Promise<undefined> {
  await inTransactionOf(run.client, async () => {
    await run.store.removeNotSavedSince(run.startedAt);
    const done: State = { step: "done", products, collections };
    await update(run.client, run, "state = $3, next_attempt_at = null", done);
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
  /** Starts a new import, also when one is running. */
  queue(client: PoolClient, installation: Installation): Promise<void>;
  /** Starts an import only if the shop has none, or if the last one failed. */
  queueIfNecessary(installation: Installation): Promise<void>;
  /** Gives undefined for a shop without an import. */
  readStatus(shop: string): Promise<ImportStatus | undefined>;
  run: Shopify["runImports"];
}

export function createImports(pool: Pool, catalog: Catalog, graphql: Shopify["graphql"]): Imports {
  /** Gives undefined when a different process has the lock. A crash also removes the lock. */
  async function tryLock(shop: string) {
    const client = await pool.connect();
    // Without a listener, a lost connection stops the process. The active query also rejects.
    const ignore = () => {};
    client.on("error", ignore);
    const release = async () => {
      const isLost = await client.query("select pg_advisory_unlock_all()").then(
        () => false,
        () => true,
      );
      client.off("error", ignore);
      client.release(isLost);
    };
    try {
      const { rows } = await client.query<{ locked: boolean }>(
        "select pg_try_advisory_lock(hashtextextended($1, 1)) as locked",
        [shop],
      );
      if (rows[0]?.locked) return { client, release };
    } catch (error) {
      await release();
      throw error;
    }
    await release();
    return undefined;
  }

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
      storeId: StoreId;
    }>(
      `select run_id as id, client_id as "clientId", started_at as "startedAt", state,
         store_id as "storeId"
       from shopify_import join shopify_shop on domain = shop
       where shop = $1 and next_attempt_at <= clock_timestamp()`,
      [shop],
    );
    const [job] = rows;
    if (!job) return;
    const { state, clientId, storeId, ...rest } = job;
    const run: Run = {
      ...rest,
      client,
      shop,
      signal,
      store: catalog.forStore(storeId, client),
      graphql: (query, variables) =>
        graphql(
          { clientId, shop },
          query,
          variables,
          AbortSignal.any([signal, AbortSignal.timeout(GRAPHQL_TIMEOUT_MS)]),
        ),
      log: (message) => log(`The import of store ${storeId} ${message}`),
    };
    try {
      await advance(run, state);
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
    async queue(client, { shop, clientId }) {
      await client.query(QUEUE, [shop, clientId, START]);
    },

    async queueIfNecessary({ shop, clientId }) {
      await pool.query(`${QUEUE} where shopify_import.state->>'step' = 'failed'`, [
        shop,
        clientId,
        START,
      ]);
    },

    async readStatus(shop) {
      const { rows } = await pool.query<{ state: State }>(
        "select state - 'plan' as state from shopify_import where shop = $1",
        [shop],
      );
      if (!rows[0]) return undefined;
      const { state } = rows[0];
      const { products, collections } = state;
      if (state.step === "failed") {
        return { state: "failed", reason: state.reason, products, collections };
      }
      return { state: state.step === "done" ? "done" : "running", products, collections };
    },

    async run({ signal, log }) {
      const working = new Map<string, Promise<void>>();
      async function startWork() {
        const { rows } = await pool.query<{ shop: string }>(
          `select shop from shopify_import where next_attempt_at <= clock_timestamp()
           order by next_attempt_at`,
        );
        for (const { shop } of rows) {
          if (working.size >= MAX_RUNS || signal.aborted) return;
          if (working.has(shop)) continue;
          const lock = await tryLock(shop);
          if (!lock) continue;
          const done = work(lock.client, shop, signal, log)
            .catch((error) => log(`An import stopped: ${describeError(error)}`))
            .finally(lock.release)
            .finally(() => working.delete(shop));
          working.set(shop, done);
        }
      }

      while (!signal.aborted) {
        const pause = await startWork().then(
          () => LOOK_FOR_WORK_MS,
          (error) => {
            log(`The server cannot look for imports: ${describeError(error)}`);
            return PAUSE_AFTER_ERROR_MS;
          },
        );
        await sleep(pause, undefined, { signal }).catch(() => {});
      }
      await Promise.all(working.values());
    },
  };
}
