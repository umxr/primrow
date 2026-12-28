import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createCatalog, migrate, type Product, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { startOpenSearch, type TestEngine } from "../../../tests/acceptance/opensearch.ts";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { DOCUMENT_VERSION, toDocument } from "./document.ts";
import { type SearchEngine, SearchEngineError } from "./engine.ts";
import { createOpenSearchEngine, readIndexStates, runIndexer } from "./index.ts";

let database: TestDatabase;
let openSearch: TestEngine;
let pool: Pool;
let engine: SearchEngine;
let catalog: ReturnType<typeof createCatalog>;
let log: string[] = [];
const stops: (() => Promise<void>)[] = [];

beforeAll(async () => {
  [database, openSearch] = await Promise.all([startPostgres(), startOpenSearch()]);
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  catalog = createCatalog(pool);
  engine = createOpenSearchEngine({ url: openSearch.url, requestTimeoutMs: 10_000 });
}, 300_000);

afterEach(async () => {
  await stopIndexers();
  log = [];
});

afterAll(async () => {
  await Promise.all([pool?.end(), engine?.close()]);
  await Promise.all([database?.stop(), openSearch?.stop()]);
});

/** Each server process has its own connections. */
function startIndexer(changes: Partial<SearchEngine> = {}, url = database.url) {
  const pool = new Pool({ connectionString: url, max: 8 });
  pool.on("error", () => {});
  const controller = new AbortController();
  const running = runIndexer({
    pool,
    engine: { ...engine, ...changes },
    signal: controller.signal,
    log: (message) => log.push(message),
  });
  stops.push(async () => {
    controller.abort();
    await running;
    await pool.end();
  });
}
const stopIndexers = () => Promise.all(stops.splice(0).map((stop) => stop()));

const product = (id: string, title: string, changes: Partial<Product> = {}): Product => ({
  id,
  title: { en: title },
  description: { en: "" },
  tags: [],
  images: [],
  publishedIn: ["eu"],
  variants: [],
  metafields: {},
  ...changes,
});

async function newStore(
  products: Product[],
  market = "eu",
  defaultLocale = "en",
  { createStore, forStore } = catalog,
) {
  const id = await createStore({ defaultLocale });
  const store = forStore(id);
  await store.saveMarkets([{ id: market, currency: "EUR" }]);
  await store.saveProducts(products);
  return { ...store, id };
}

const find = async (id: StoreId, text: string, { locale = "en", market = "eu" } = {}) =>
  (await engine.search(id, { text, locale, market, limit: 100 })).products
    .map(({ id }) => id)
    .sort();
const HATS = { text: "hat", locale: "en", market: "eu", limit: 1 };
const liveIndex = async (id: StoreId) => (await engine.readIndexes(id)).get(id)?.live;
const soon = <T>(read: () => Promise<T>, expected: T) =>
  expect.poll(() => read().catch(String), { timeout: 15_000, interval: 50 }).toEqual(expected);

it("ignores a write that is older than a change or a deletion", async () => {
  const id = await catalog.createStore({ defaultLocale: "en" });
  const index = await engine.createIndex(id, "en");
  const write = (revision: number, title?: string) =>
    engine.write(index, [
      { id: "1", revision, ...(title && { document: toDocument(product("1", title), "en") }) },
    ]);
  expect(await write(5, "New")).toEqual([]);
  expect(await write(4, "Old")).toEqual([]);
  await engine.makeLive(id, index);
  expect([await find(id, "new"), await find(id, "old")]).toEqual([["1"], []]);

  const next = await engine.createIndex(id, "en");
  await engine.write(next, [{ id: "1", revision: 6 }]);
  await engine.write(next, [
    { id: "1", revision: 5, document: toDocument(product("1", "New"), "en") },
  ]);
  await engine.makeLive(id, next, index);
  expect(await find(id, "new")).toEqual([]);
});

it("cannot make a deleted index again, or replace the index of a different server", async () => {
  const id = await catalog.createStore({ defaultLocale: "en" });
  const [slow, live] = [await engine.createIndex(id, "en"), await engine.createIndex(id, "en")];
  await engine.makeLive(id, live);
  await engine.deleteIndexes(id, [slow], live);
  const late = [{ id: "1", revision: 1, document: toDocument(product("1", "Late"), "en") }];
  await expect(engine.write(slow, late)).rejects.toThrow("index_not_found");
  await expect(engine.makeLive(id, slow)).rejects.toThrow("index_not_found");

  const other = await engine.createIndex(id, "en");
  await expect(engine.makeLive(id, other, slow)).rejects.toThrow();
  await expect(engine.deleteIndexes(id, [live], slow)).rejects.toThrow();
  expect((await liveIndex(id))?.name).toBe(live);
});

it("gives the words of a store the rules of its default language", async () => {
  const title = { en: "Party dress", fr: "Robe box" };
  const products = [product("1", "", { title, description: { en: "", fr: "" } })];
  const french = await newStore(products, "eu", "fr");
  const english = await newStore(products);
  startIndexer();
  for (const { id } of [french, english])
    await soon(() => find(id, "robe", { locale: "fr" }), ["1"]);
  const read = async (id: StoreId) => [
    await find(id, "boxes", { locale: "fr" }),
    await find(id, "dresses", { locale: "en" }),
    await find(id, "dresses", { locale: "fr" }),
  ];
  // A shopper who reads French also finds the text of the default language, but no other one.
  expect(await read(french.id)).toEqual([[], ["1"], []]);
  expect(await read(english.id)).toEqual([[], ["1"], ["1"]]);
});

it("makes a new index only when the rules for the default language change", async () => {
  const store = await newStore(
    [product("1", "", { title: { nl: "Berries" }, description: { nl: "" } })],
    "eu",
    "nl",
  );
  startIndexer();
  await soon(() => find(store.id, "berries"), ["1"]);
  // "berry" is not the start of "berries", so only the English rules find it.
  expect(await find(store.id, "berry")).toEqual([]);
  const dutch = await liveIndex(store.id);

  await store.changeDefaultLocale("fr");
  await stopIndexers();
  startIndexer(); // The first comparison is immediate.
  await store.saveProducts([product("2", "", { title: { fr: "Gants" }, description: { fr: "" } })]);
  await soon(() => find(store.id, "gants"), ["2"]);
  expect(await liveIndex(store.id)).toEqual(dutch);

  await store.changeDefaultLocale("en");
  await stopIndexers();
  startIndexer();
  await soon(() => find(store.id, "berry"), ["1"]);
  expect((await liveIndex(store.id))?.name).not.toBe(dutch?.name);
  // The searches use the new index a short time before the server deletes the old one.
  await soon(async () => (await engine.readIndexes(store.id)).get(store.id)?.others, []);
});

it("makes a new index when the old one does not tell its default language", async () => {
  const store = await newStore([product("1", "Hats")]);
  startIndexer();
  await soon(() => find(store.id, "hat"), ["1"]);
  await stopIndexers();
  const old = await liveIndex(store.id);
  // As the indexes of the previous version
  const response = await fetch(`${openSearch.url}/${old?.name}/_mapping`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ _meta: { version: DOCUMENT_VERSION } }),
  });
  expect(response.status).toBe(200);
  startIndexer();
  await soon(async () => (await liveIndex(store.id))?.defaultLocale, "en");
  expect((await liveIndex(store.id))?.name).not.toBe(old?.name);
});

it("tells which index lost its data, and makes a new one after its deletion", async () => {
  const store = await newStore([product("1", "Hats")]);
  const good = await newStore([product("1", "Hats")]);
  const damaged = `primrow-${store.id}-1`;
  // The engine finds no place for this index, so its state is the same as after a damaged disk.
  const url = `${openSearch.url}/${damaged}?wait_for_active_shards=0`;
  const response = await fetch(url, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      settings: { "index.routing.allocation.require._name": "none" },
      mappings: { _meta: { version: DOCUMENT_VERSION, defaultLocale: "en" } },
      aliases: { [`primrow-${store.id}`]: {} },
    }),
  });
  expect(response.ok).toBe(true);
  startIndexer();
  await soon(() => find(good.id, "hat"), ["1"]);
  const { states } = await readIndexStates(engine, [store.id, good.id]);
  expect([...states.values()]).toEqual(["damaged", "ready"]);

  // docs/self-hosting.md tells the operator to do this.
  await openSearch.request("DELETE", `/primrow-${store.id}-*`);
  await soon(() => find(store.id, "hat"), ["1"]);
  expect(await engine.listDamagedIndexes()).not.toContain(damaged);
});

it("skips only the product that the engine refuses, and logs no text", async () => {
  const good = Array.from({ length: 20 }, (_, i) => product(`p${i}`, "Good"));
  const long = `long${"x".repeat(600)}`;
  const store = await newStore([...good, product(long, "Secret")]);
  startIndexer();
  await soon(async () => (await find(store.id, "good")).length, 20);
  await store.saveProducts([product(long, "Secret"), product("p1", "Changed")]);
  await soon(() => find(store.id, "changed"), ["p1"]);
  await soon(() => catalog.listChangedStores(), []);
  expect(log.filter((line) => line.includes(long)).length).toBeGreaterThan(1);
  expect(log.join()).not.toMatch(/good|secret|changed/i);
});

it("removes the old document when the engine refuses the new one", async () => {
  const store = await newStore([product("1", "Hat"), product("2", "Hat")]);
  startIndexer();
  await soon(() => find(store.id, "hat"), ["1", "2"]);
  // The engine accepts 1,000 fields, and each language is one field.
  const locales = ["en", ...Array.from({ length: 1100 }, (_, i) => `l${i}`)];
  const title = Object.fromEntries(locales.map((locale) => [locale, "Hidden"]));
  await store.saveProducts([product("1", "", { title, publishedIn: [] })]);
  await soon(() => find(store.id, "hat"), ["2"]);
  await soon(() => catalog.listChangedStores(), []);
});

it("shows each change while the engine cannot make a new index", { timeout: 60_000 }, async () => {
  const store = await newStore([product("1", "Hat")]);
  startIndexer();
  await soon(() => find(store.id, "hat"), ["1"]);
  const before = (await liveIndex(store.id))?.name;
  const setAllocation = (enable: "none" | null) =>
    fetch(`${openSearch.url}/_cluster/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ persistent: { "cluster.routing.allocation.enable": enable } }),
    });
  // The engine makes the index, but it has no place for its data.
  await setAllocation("none");
  try {
    await engine.requestRebuild(store.id);
    await vi.waitUntil(async () => (await engine.readIndexes(store.id)).get(store.id)?.others[0], {
      timeout: 15_000,
    });
    await store.saveProducts([product("1", "Cap")]);
    await soon(() => find(store.id, "cap"), ["1"]);
    expect((await liveIndex(store.id))?.name).toBe(before);
  } finally {
    await setAllocation(null);
  }
  await expect
    .poll(async () => (await liveIndex(store.id))?.name, { timeout: 40_000 })
    .not.toBe(before);
  expect(await find(store.id, "cap")).toEqual(["1"]);
});

it("shows a change before the next try of a build that failed", async () => {
  const store = await newStore([product("1", "Hat")]);
  startIndexer();
  await soon(() => find(store.id, "hat"), ["1"]);
  await stopIndexers();
  await engine.requestRebuild(store.id);
  let tries = 0;
  startIndexer({
    async createIndex() {
      tries++;
      throw new SearchEngineError("index_create_block_exception");
    },
  });
  // The next try comes after 8 seconds.
  await vi.waitUntil(() => tries === 4, { timeout: 15_000 });
  await store.saveProducts([product("1", "Cap")]);
  await soon(() => find(store.id, "cap"), ["1"]);
  expect(tries).toBe(4);
}, 40_000);

it("leaves no index when a store is deleted while the engine is slow and has a fault", async () => {
  const store = await newStore([product("1", "Hat")]);
  startIndexer();
  await soon(() => find(store.id, "hat"), ["1"]);
  await stopIndexers();
  await engine.requestRebuild(store.id);
  const { promise: arrival, resolve: arrive } = Promise.withResolvers<void>();
  const creations: Promise<string>[] = [];
  let failures = 0;
  startIndexer({
    createIndex(...store) {
      const creation = arrival.then(() => engine.createIndex(...store));
      creations.push(creation);
      return creation;
    },
    async write() {
      failures++;
      throw new SearchEngineError("503");
    },
  });
  await store.saveProducts([product("1", "Cap")]);
  await vi.waitUntil(() => failures > 0, { timeout: 10_000 });
  await catalog.deleteStore(store.id);
  // In this time, a job can delete the store if the build releases its lock.
  await sleep(4000);
  arrive();
  await Promise.all(creations);
  await soon(() => catalog.listDeletedStores(), []);
  await soon(async () => (await engine.readIndexes(store.id)).size, 0);
}, 40_000);

it("does the work of each store one time when two servers operate", async () => {
  const stores = await Promise.all([1, 2, 3, 4].map((i) => newStore([product("1", `Hat ${i}`)])));
  startIndexer();
  startIndexer();
  for (const { id } of stores) await soon(() => find(id, "hat"), ["1"]);
  await Promise.all(stores.map((store) => store.saveProducts([product("2", "Hat")])));
  for (const { id } of stores) await soon(() => find(id, "hat"), ["1", "2"]);
  for (const { id } of stores) {
    expect(log.filter((line) => line.includes(id) && line.includes("is new"))).toHaveLength(1);
  }
  expect(log).toHaveLength(stores.length);
});

it("has each change from the time of the copy in the old and in the new index", async () => {
  const store = await newStore([product("a", "Red hat"), product("b", "Red cap")]);
  startIndexer();
  await soon(() => find(store.id, "red"), ["a", "b"]);
  await stopIndexers();
  const before = (await liveIndex(store.id))?.name;
  await engine.requestRebuild(store.id);

  let isChanged = false;
  startIndexer({
    async write(index, writes) {
      const refused = await engine.write(index, writes);
      if (index !== before && !isChanged) {
        isChanged = true;
        const { rows } = await pool.query("select clock_timestamp() as now");
        await store.saveMarkets([{ id: "eu", currency: "EUR" }]);
        await store.saveProducts([product("a", "Blue hat")]);
        await store.removeNotSavedSince(rows[0].now);
      }
      return refused;
    },
    async makeLive(id, index, previous) {
      await soon(() => find(id, "blue"), ["a"]);
      await soon(() => find(id, "red"), []);
      await engine.makeLive(id, index, previous);
    },
  });
  await vi.waitUntil(async () => (await liveIndex(store.id))?.name !== before, { timeout: 15_000 });
  expect([await find(store.id, "blue"), await find(store.id, "red")]).toEqual([["a"], []]);
}, 40_000);

it("writes each product of a new store one time, and also a change during the build", async () => {
  // The build reads the products by their ID, but the oldest change is the highest ID here.
  const ids = Array.from({ length: 1200 }, (_, i) => String(9999 - i));
  const store = await newStore(ids.map((id) => product(id, "Hat")));
  const written: string[] = [];
  startIndexer({
    async write(index, writes) {
      // This change comes after the build read the product.
      if (written.length === 0) await store.saveProducts([product("8800", "Glove")]);
      written.push(...writes.map(({ id }) => id));
      return engine.write(index, writes);
    },
  });
  await soon(() => find(store.id, "glove"), ["8800"]);
  await soon(() => store.readChangedProducts(), []);
  expect(written.toSorted()).toEqual([...ids, "8800"].toSorted());
});

it("keeps a change of a product that the build read before and writes later", async () => {
  const ids = Array.from({ length: 1200 }, (_, i) => String(1000 + i));
  const store = await newStore(ids.map((id) => product(id, "Hat")));
  /** Changes products on the second page after the build read it, but before the build writes it. */
  async function build(changed: string, removed: string) {
    const old = (await liveIndex(store.id))?.name;
    let isChanged = false;
    startIndexer({
      async write(index, writes) {
        if (index !== old && !isChanged) {
          isChanged = true;
          await sleep(500);
          await store.saveProducts([product(changed, "Glove")]);
          await store.removeProducts([removed]);
        }
        return engine.write(index, writes);
      },
    });
    const isNew = async () => ![old, undefined].includes((await liveIndex(store.id))?.name);
    await vi.waitUntil(isNew, { timeout: 15_000 });
    await soon(() => store.readChangedProducts(), []);
    await stopIndexers();
  }
  const countHats = async () => (await engine.search(store.id, HATS)).total;

  await build("1600", "1601");
  await soon(() => find(store.id, "glove"), ["1600"]);
  await soon(countHats, 1198);
  await engine.requestRebuild(store.id);
  await build("1700", "1701");
  await soon(() => find(store.id, "glove"), ["1600", "1700"]);
  await soon(countHats, 1196);
}, 40_000);

it("reads the next changes while the engine writes, and keeps a change after this read", async () => {
  const ids = Array.from({ length: 1200 }, (_, i) => String(1000 + i));
  const store = await newStore(ids.map((id) => product(id, "Hat")));
  startIndexer();
  await soon(async () => (await engine.search(store.id, HATS)).total, ids.length);
  await soon(() => store.readChangedProducts(), []);
  await stopIndexers();

  await store.saveProducts(ids.map((id) => product(id, "Cap")));
  const changes = await store.readChangedProducts();
  const isFirst = new Set(changes.map(({ id }) => id));
  const [changed = "", removed = ""] = ids.filter((id) => !isFirst.has(id));
  const titles: unknown[] = [];
  startIndexer({
    async write(index, writes) {
      // The products of the second batch change after their read, but before their write.
      if (writes.some(({ id }) => id === changes[0]?.id)) {
        await sleep(1000);
        await store.saveProducts([product(changed, "Glove")]);
        await store.removeProducts([removed]);
      }
      const write = writes.find(({ id }) => id === changed);
      if (write) titles.push(write.document?.card.title.default);
      // The products of a write that fails must stay in the list.
      if (write && titles.length === 1) throw new SearchEngineError("busy");
      return engine.write(index, writes);
    },
  });
  await soon(() => find(store.id, "glove"), [changed]);
  await soon(() => store.readChangedProducts(), []);
  expect(titles).toEqual(["Cap", "Glove"]);
  const caps = await engine.search(store.id, { ...HATS, text: "cap" });
  expect(caps.total).toBe(ids.length - 2);
}, 40_000);

it("writes a late change also when the store gets new changes all the time", async () => {
  const ids = Array.from({ length: 1200 }, (_, i) => String(1000 + i));
  const store = await newStore([product("late", "Hat")]);
  startIndexer();
  await soon(() => find(store.id, "hat"), ["late"]);
  await soon(() => store.readChangedProducts(), []);
  await stopIndexers();

  // This save has the lowest revision, but no other connection sees it before its commit.
  const client = await pool.connect();
  await client.query("begin");
  await catalog.forStore(store.id, client).saveProducts([product("late", "Glove")]);
  await store.saveProducts(ids.map((id) => product(id, "Cap")));
  let writes = 0;
  startIndexer({
    async write(index, changes) {
      if (++writes === 1) {
        await client.query("commit");
        client.release();
      }
      // Each write leaves a new change, so the list is never empty.
      await store.saveProducts([product("1000", `Cap ${writes}`)]);
      return engine.write(index, changes);
    },
  });
  await soon(() => find(store.id, "glove"), ["late"]);
  expect(writes).toBeGreaterThan(20);
}, 40_000);

it("sends several writes at the same time only while no shopper can search", async () => {
  // In the usual database, the stores of the other tests have an index.
  await pool.query("create database empty");
  const url = new URL(database.url);
  url.pathname = "/empty";
  const own = new Pool({ connectionString: url.href });
  await migrate(own);
  // The last page has 103 products, which do not divide into equal parts.
  const products = Array.from({ length: 603 }, (_, i) => product(String(i), "Hat"));
  const ids = new Set<StoreId>();
  /** Gives the highest number of active writes during the build of a new store. */
  async function build() {
    let [active, highest] = [0, 0];
    const { id } = await newStore(products, "eu", "en", createCatalog(own));
    ids.add(id);
    startIndexer(
      {
        readIndexes: async (id) =>
          new Map([...(await engine.readIndexes(id))].filter(([id]) => ids.has(id))),
        async write(index, writes) {
          highest = Math.max(highest, ++active);
          await sleep(50);
          return engine.write(index, writes).finally(() => active--);
        },
      },
      url.href,
    );
    await soon(async () => (await engine.search(id, HATS)).total, products.length);
    await stopIndexers();
    return highest;
  }
  expect(await build()).toBeGreaterThan(1);
  expect(await build()).toBe(1);
  await own.end();
}, 40_000);

it("deletes the index of a store that disappears during a build, and continues", async () => {
  const store = await newStore([product("1", "Hat")]);
  startIndexer({
    async write(index, writes) {
      if (index.includes(store.id)) await catalog.deleteStore(store.id);
      return engine.write(index, writes);
    },
  });
  await vi.waitUntil(async () => !(await catalog.listStores()).some(({ id }) => id === store.id), {
    timeout: 15_000,
  });
  const other = await newStore([product("1", "Hat")]);
  await soon(() => find(other.id, "hat"), ["1"]);
  await soon(async () => (await engine.readIndexes(store.id)).size, 0);
});

it("keeps the index of a store that is in a different database", async () => {
  const id = randomUUID() as StoreId;
  const [index, unfinished] = [
    await engine.createIndex(id, "en"),
    await engine.createIndex(id, "en"),
  ];
  await engine.makeLive(id, index);
  startIndexer();
  const [store, deleted] = [await newStore([product("1", "Hat")]), await newStore([])];
  await soon(() => find(store.id, "hat"), ["1"]);
  await soon(() => find(deleted.id, "hat"), []);
  await catalog.deleteStore(deleted.id);
  await soon(() => catalog.listDeletedStores(), []);
  expect((await engine.readIndexes(deleted.id)).size).toBe(0);
  const kept = (await engine.readIndexes(id)).get(id);
  expect(kept).toMatchObject({ live: { name: index }, others: [unfinished] });
});

it("does not change the index of a newer server", async () => {
  const store = await newStore([product("1", "Hat")]);
  const index = await engine.createIndex(store.id, "en");
  await engine.makeLive(store.id, index);
  const version = DOCUMENT_VERSION + 1;
  await fetch(`${openSearch.url}/${index}/_mapping`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ _meta: { version } }),
  });
  startIndexer();
  const other = await newStore([product("1", "Hat")]);
  await soon(() => find(other.id, "hat"), ["1"]);
  await store.saveProducts([product("1", "Cap")]);
  await other.saveProducts([product("1", "Cap")]);
  await soon(() => find(other.id, "cap"), ["1"]);
  expect(await liveIndex(store.id)).toEqual({ name: index, version });
  expect(await find(store.id, "hat cap")).toEqual([]);
  expect(await catalog.listChangedStores()).toEqual([store.id]);
  await catalog.deleteStore(store.id);
});

it("accepts special characters in the ID of a market and in a request", async () => {
  const market = "gid://shopify/Market/1.5:*";
  const store = await newStore(
    [
      product("1", "Hat", { title: { en: "Hat", de: "Hut" }, publishedIn: [market] }),
      // The first text of a field sets the type of the field.
      product("0", "2026-01-01", { publishedIn: [market] }),
      product("3", "Hat of the year", { publishedIn: [market] }),
      product("4", "Hat", { publishedIn: [] }),
    ],
    market,
  );
  startIndexer();
  await soon(() => find(store.id, "hat", { market }), ["1", "3"]);
  expect(await find(store.id, "hat", { market: "*" })).toEqual([]);
  expect(await find(store.id, "2026", { market })).toEqual(["0"]);
  expect(await find(store.id, "hut", { market, locale: "de" })).toEqual(["1"]);
  for (const locale of ["*", "", "d*", "de^9"]) {
    expect(await find(store.id, "hut", { market, locale }), locale).toEqual([]);
    expect(await find(store.id, "hat", { market, locale }), locale).toEqual(["1", "3"]);
  }
});

it("accepts products with many metafields, languages and markets", async () => {
  const names = (count: number, name: string) => Array.from({ length: count }, (_, i) => name + i);
  const texts = (text: string) =>
    Object.fromEntries(["en", ...names(20, "l")].map((locale) => [locale, `${text} ${locale}`]));
  const markets = names(50, "market");
  const store = await newStore([]);
  await store.saveMarkets(markets.map((id) => ({ id, currency: "EUR" })));
  await store.saveProducts(
    ["1", "2"].map((id) =>
      product(id, "", {
        title: texts("title"),
        description: texts("description"),
        productType: texts("type"),
        publishedIn: markets,
        variants: [
          {
            id: "v",
            available: true,
            options: [{ name: texts("name"), value: texts("value") }],
            prices: Object.fromEntries(markets.map((id) => [id, { amount: "1", currency: "EUR" }])),
          },
        ],
        metafields: Object.fromEntries(
          // Each product has its own 500 keys.
          names(500, `p${id}.key`).map((key, i) => [
            key,
            i % 2 === 0
              ? { type: "number", value: i }
              : { type: "localizedText", value: texts(key) },
          ]),
        ),
      }),
    ),
  );
  startIndexer();
  await soon(() => find(store.id, "l7 p1.key499", { locale: "l7", market: "market49" }), ["1"]);
  expect(await find(store.id, "description", { market: "market0" })).toEqual(["1", "2"]);
  expect(log).toHaveLength(1);
});

it("writes few messages while the engine is away", async () => {
  const away = createOpenSearchEngine({ url: "http://127.0.0.1:1" });
  const store = await newStore([product("1", "Hat")]);
  startIndexer(away);
  await vi.waitUntil(() => log.length >= 2, { timeout: 10_000 });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  expect(log.length).toBeLessThan(4);
  expect(log[0]).toContain("ConnectionError");
  await stopIndexers();
  await away.close();
  await catalog.deleteStore(store.id);
});
