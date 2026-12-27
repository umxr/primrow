import { setTimeout as sleep } from "node:timers/promises";
import {
  createCatalog,
  type Locale,
  type ProductState,
  type StoreCatalog,
  type StoreId,
  tryLock,
} from "@primrow/core";
import type { Pool } from "pg";
import { DOCUMENT_VERSION, toDocument } from "./document.ts";
import {
  type IndexWrite,
  type SearchEngine,
  SearchEngineError,
  type StoreIndexes,
} from "./engine.ts";
import { isEnglish } from "./words.ts";

export interface IndexerOptions {
  /** Not the pool of the searches: each job keeps one connection while it waits for the engine. */
  pool: Pool;
  engine: SearchEngine;
  signal: AbortSignal;
  /** Gets only IDs, counts and error codes. */
  log: (message: string) => void;
}

/** The builds can use only some of the places, so that the changes of other stores continue. */
const MAX_BUILDS = 2;
/** The engine uses one processor for each write. */
const PARTS_OF_PAGE = 4;
const MAX_JOBS = 4;
const LOOK_FOR_CHANGES_MS = 500;
const COMPARE_MS = 3000;
/** Shoppers must see a change soon after the engine operates again. */
const MAX_WAIT_MS = 10_000;
/**
 * After these batches, a store with many changes gives its place to a store that waits. The next pass
 * starts again from the oldest change, and only this finds a late save with a lower revision. With a
 * higher limit, such a change waits longer.
 */
const MAX_BATCHES = 20;

const NO_INDEXES: StoreIndexes = { others: [] };

/** The engine has rules for English words, and it cannot change them in an index with products. */
const hasRulesOf = (locale: Locale, { live }: StoreIndexes) =>
  live?.defaultLocale !== undefined && isEnglish(live.defaultLocale) === isEnglish(locale);

const needsBuild = (indexes: StoreIndexes, defaultLocale: Locale) => {
  const { live, others } = indexes;
  if (live?.version !== DOCUMENT_VERSION) return !live || live.version < DOCUMENT_VERSION;
  return others.length > 0 || !hasRulesOf(defaultLocale, indexes);
};

/** A higher version belongs to a newer server, which does all work for that store. */
const acceptsChanges = ({ live }: StoreIndexes) =>
  live !== undefined && live.version <= DOCUMENT_VERSION;

const toWrites = (states: ProductState[]): IndexWrite[] =>
  states.map(({ id, revision, product, ...state }) => ({
    id,
    revision,
    ...(product && {
      document: toDocument(product, state.defaultLocale, state.collections, state.storeLocale),
    }),
  }));

/** Each failure makes the wait longer and the messages in the log more rare. */
function createRetries(log: (message: string) => void) {
  const failures = new Map<string, { count: number; retryAt: number }>();
  return {
    waitMs: (name: string) => (failures.get(name)?.retryAt ?? 0) - Date.now(),
    succeed(name: string) {
      if (failures.delete(name)) log(`${name} operates again`);
    },
    fail(name: string, error: unknown) {
      const count = (failures.get(name)?.count ?? 0) + 1;
      const wait = Math.min(LOOK_FOR_CHANGES_MS * 2 ** count, MAX_WAIT_MS);
      failures.set(name, { count, retryAt: Date.now() + wait });
      if (!Number.isInteger(Math.log2(count))) return;
      // The messages of PostgreSQL, which have a code, can contain data of a merchant.
      const { code, message } = error as Error & { code?: string };
      log(`${name} has failure ${count}: ${code ?? message}`);
    },
  };
}

/**
 * Keeps the search index of each store equal to its catalog until the signal stops it. Each server
 * process runs it one time. Its jobs keep up to 6 connections of the pool: the builds do not count
 * the other jobs. Its short queries need some more.
 */
export async function runIndexer({ pool, engine, signal, log }: IndexerOptions): Promise<void> {
  const catalog = createCatalog(pool);
  const retries = createRetries(log);
  type Work = (storeId: StoreId, store: StoreCatalog) => Promise<void>;
  const jobs = new Map<StoreId, { work: Work; done: Promise<void> }>();

  /** What the last comparison found. A job reads the indexes of its store again. */
  let stores: { id: StoreId; defaultLocale: Locale }[] = [];
  let indexes = new Map<StoreId, StoreIndexes>();
  let compareAt = 0;
  const indexesOf = (storeId: StoreId) => indexes.get(storeId) ?? NO_INDEXES;

  async function compare() {
    indexes = await engine.readIndexes();
    stores = await catalog.listStores();
    compareAt = Date.now() + COMPARE_MS;
  }

  async function readIndexesOf(storeId: StoreId) {
    const found = (await engine.readIndexes(storeId)).get(storeId) ?? NO_INDEXES;
    indexes.set(storeId, found);
    return found;
  }

  async function write(storeId: StoreId, targets: string[], writes: IndexWrite[]) {
    await Promise.all(
      targets.map(async (index) => {
        const refused = await engine.write(index, writes);
        for (const { id, code } of refused) {
          log(`The index of store ${storeId} does not accept product ${id}: ${code}`);
        }
        // The old document can show a product that is hidden now, or an old price.
        const ids = new Set(refused.map(({ id }) => id));
        const removals = writes.filter(({ id }) => ids.has(id));
        await engine.write(
          index,
          removals.map(({ id, revision }) => ({ id, revision })),
        );
      }),
    );
  }

  /** The writes of a build take processors from the searches, but only a live index has searches. */
  function divide(page: IndexWrite[]) {
    const isSearched = [...indexes.values()].some(({ live }) => live !== undefined);
    const size = isSearched ? page.length : Math.ceil(page.length / PARTS_OF_PAGE);
    return Array.from({ length: Math.ceil(page.length / size) }, (_, part) =>
      page.slice(part * size, (part + 1) * size),
    );
  }

  /** A crash before the end only repeats the same writes. */
  async function writeNextChanges(store: StoreCatalog, storeId: StoreId, targets: string[]) {
    const changes = await store.readChangedProducts();
    if (changes.length === 0) return;
    await write(storeId, targets, toWrites(changes));
    await store.forgetChanges(changes);
  }

  async function writeChangesTo(live: string, storeId: StoreId, store: StoreCatalog) {
    let changes = await store.readChangedProducts();
    for (let batch = 0; batch < MAX_BATCHES && changes.length > 0; batch++) {
      signal.throwIfAborted();
      // The next changes become ready while the engine writes. A product that changes after this read
      // stays in the list with a new revision.
      const [following] = await Promise.all([
        store.readChangedProducts(changes.at(-1)?.revision),
        write(storeId, [live], toWrites(changes)),
      ]);
      await store.forgetChanges(changes);
      changes = following;
    }
  }

  async function writeChanges(storeId: StoreId, store: StoreCatalog) {
    const found = await readIndexesOf(storeId);
    if (found.live && acceptsChanges(found)) await writeChangesTo(found.live.name, storeId, store);
  }

  /**
   * An engine without space can need 30 seconds to refuse a new index, and the build then starts
   * again. The shoppers must see each change also in this time. The job keeps the lock of the store
   * until the engine answers, because nothing finds an index that arrives after a deletion.
   */
  async function createIndex(
    storeId: StoreId,
    defaultLocale: Locale,
    store: StoreCatalog,
    live?: string,
  ) {
    let isCreating = true;
    const creation = engine.createIndex(storeId, defaultLocale).finally(() => {
      isCreating = false;
    });
    const end = creation.catch(() => {});
    while (live && isCreating && !signal.aborted) {
      await writeChangesTo(live, storeId, store).catch((error) => {
        // The changes stay in their list, and the next pass writes them. After a failure of the
        // database, this job has no lock, and a different one must continue.
        if (!(error instanceof SearchEngineError || signal.aborted)) throw error;
      });
      await Promise.race([end, sleep(LOOK_FOR_CHANGES_MS)]);
    }
    return creation;
  }

  /** The lock of the store makes sure that no build is active. */
  async function removeDeleted(storeId: StoreId) {
    const { live, others } = await readIndexesOf(storeId);
    const all = live ? [live.name, ...others] : others;
    if (all.length > 0) await engine.deleteIndexes(storeId, all);
    await catalog.forgetDeletedStore(storeId);
    log(`Store ${storeId} is deleted, and its index too`);
  }

  /** Also deletes what a crash left behind. */
  async function build(storeId: StoreId, store: StoreCatalog) {
    // After this, a deletion of the store waits in its list until this build releases the lock.
    const defaultLocale = await store.readDefaultLocale();
    if (defaultLocale === undefined) return;
    const found = await readIndexesOf(storeId);
    if (!needsBuild(found, defaultLocale)) return;
    const live = found.live?.name;
    if (found.others.length > 0) await engine.deleteIndexes(storeId, found.others, live);

    if (found.live?.version !== DOCUMENT_VERSION || !hasRulesOf(defaultLocale, found)) {
      const next = await createIndex(storeId, defaultLocale, store, live);
      let count = 0;
      const read = async (after: string) => toWrites(await store.readProductsAfter(after));
      let page = await read("");
      while (page.length > 0) {
        signal.throwIfAborted();
        // The next page becomes ready while the engine writes. A product can change after this read,
        // but the engine refuses a page that is older than the change.
        const [following] = await Promise.all([
          read(page.at(-1)?.id ?? ""),
          ...divide(page).map((part) => write(storeId, [next], part)),
        ]);
        // The shoppers continue to see each change.
        if (live) await writeNextChanges(store, storeId, [live, next]);
        // No shopper waits for these changes, and the new index has them. Without this, the engine
        // gets each product of a new store two times.
        else await store.forgetChanges(page);
        count += page.length;
        page = following;
      }
      if (!live) await writeChangesTo(next, storeId, store);
      await engine.makeLive(storeId, next, live);
      log(`The index of store ${storeId} is new and has ${count} products`);
    }
    await readIndexesOf(storeId);
  }

  async function start(storeId: StoreId, work: Work) {
    // The changes of a store do not wait for the next try of its build.
    const name = `The ${work === build ? "new index" : "index"} of store ${storeId}`;
    if (jobs.has(storeId) || retries.waitMs(name) > 0) return;
    const lock = await tryLock(pool, "index", storeId);
    if (!lock) return;
    const done = work(storeId, catalog.forStore(storeId, lock.client))
      .then(
        () => retries.succeed(name),
        (error) => {
          if (!signal.aborted) retries.fail(name, error);
        },
      )
      .then(lock.release)
      .finally(() => jobs.delete(storeId));
    jobs.set(storeId, { work, done });
  }

  async function startJobs() {
    const countBuilds = () => [...jobs.values()].filter(({ work }) => work === build).length;
    const hasIndex = (storeId: StoreId) => Number(indexesOf(storeId).live !== undefined);
    // Without an index, shoppers find nothing, so these stores do not wait for the other builds.
    for (const { id, defaultLocale } of stores.toSorted(
      (a, b) => hasIndex(a.id) - hasIndex(b.id),
    )) {
      if (signal.aborted || countBuilds() >= MAX_BUILDS) break;
      if (needsBuild(indexesOf(id), defaultLocale)) await start(id, build);
    }
    for (const storeId of await catalog.listDeletedStores()) {
      if (signal.aborted || jobs.size >= MAX_JOBS) return;
      await start(storeId, removeDeleted);
    }
    for (const storeId of await catalog.listChangedStores()) {
      if (signal.aborted || jobs.size >= MAX_JOBS) return;
      if (acceptsChanges(indexesOf(storeId))) await start(storeId, writeChanges);
    }
  }

  const all = "The comparison of stores and indexes";
  while (!signal.aborted) {
    try {
      if (Date.now() >= compareAt) await compare();
      await startJobs();
      retries.succeed(all);
    } catch (error) {
      retries.fail(all, error);
    }
    const pause = Math.max(LOOK_FOR_CHANGES_MS, retries.waitMs(all));
    await sleep(pause, undefined, { signal }).catch(() => {});
  }
  await Promise.all([...jobs.values()].map(({ done }) => done));
}
