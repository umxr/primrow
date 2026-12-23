// UMA-301: the catalog is in the search index, and a full rebuild does not interrupt searches.
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Catalog, CatalogDriver, Product } from "./catalog-driver.ts";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import type { SearchDriver, SearchTools } from "./search-driver.ts";

let database: TestDatabase;
let engine: TestEngine;
let server: PrimrowServer;
let catalog: Catalog;
let search: SearchTools;

async function load<T>(path: string): Promise<T> {
  const file = new URL(`../../packages/${path}`, import.meta.url);
  if (!existsSync(file)) throw new Error(`The part does not exist: no packages/${path}`);
  return (await import(file.href)).driver;
}

beforeAll(async () => {
  [database, engine] = await Promise.all([startPostgres(), startOpenSearch()]);
  server = await createPrimrowServer(database.url, "http://127.0.0.1:1", engine.url);
  await server.start();
  const catalogDriver = await load<CatalogDriver>("core/src/acceptance-driver.ts");
  catalog = await catalogDriver.open(database.url);
  const searchDriver = await load<SearchDriver>("search/src/acceptance-driver.ts");
  search = await searchDriver.open({ database: database.url, engine: engine.url });
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([catalog?.close(), search?.close(), server?.crash()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

const product = (id: string, title: string, changes: Partial<Product> = {}): Product => ({
  id,
  title: { en: title },
  description: { en: "" },
  publishedIn: ["uk"],
  variants: [{ id: "v", options: [], prices: [{ market: "uk", amount: 1, currency: "GBP" }] }],
  metafields: {},
  ...changes,
});

async function newStore() {
  const store = await catalog.createStore({ defaultLocale: "en" });
  await catalog.saveMarket(store, { id: "uk", currency: "GBP" });
  await catalog.saveMarket(store, { id: "de", currency: "EUR" });
  return store;
}

const find = async (store: string, text: string, { locale = "en", market = "uk" } = {}) =>
  (await search.search(store, { text, locale, market })).sort();

/** A product change must be visible in less than 10 seconds. */
const soon = <T>(read: () => Promise<T>, expected: T, timeout = 10_000) =>
  expect.poll(() => read().catch(String), { timeout, interval: 100 }).toEqual(expected);

it("finds what a shopper can see, and follows each change", { timeout: 60_000 }, async () => {
  const store = await newStore();
  await search.replaceProducts(store, [
    product("shirt", "Linen shirt", { title: { en: "Linen shirt", de: "Leinenhemd" } }),
    product("both", "Linen trousers", { publishedIn: ["uk", "de"] }),
    product("draft", "Linen draft", { publishedIn: [] }),
  ]);
  await soon(() => find(store, "linen"), ["both", "shirt"]);
  expect(await find(store, "LINEN shirt")).toEqual(["shirt"]);
  expect(await find(store, "leinenhemd", { locale: "de" })).toEqual(["shirt"]);
  expect(await find(store, "leinenhemd"), "the text of a different language").toEqual([]);
  // A shopper sees the default language when a translation is missing.
  expect(await find(store, "trousers", { locale: "de", market: "de" })).toEqual(["both"]);
  expect(await find(store, "linen", { market: "de" })).toEqual(["both"]);
  expect(await find(store, "linen", { market: "unknown" })).toEqual([]);

  await catalog.saveProduct(store, product("shirt", "Cotton shirt"));
  await catalog.saveProduct(store, product("draft", "Linen draft"));
  await catalog.saveProduct(store, product("both", "Linen trousers", { publishedIn: ["de"] }));
  await soon(() => find(store, "linen"), ["draft"]);
  expect(await find(store, "cotton")).toEqual(["shirt"]);

  await search.replaceProducts(store, [product("shirt", "Cotton shirt")]);
  await soon(() => find(store, "linen"), []);
  expect(await find(store, "shirt")).toEqual(["shirt"]);
});

it("never gives the data of a different store", { timeout: 60_000 }, async () => {
  const stores = [await newStore(), await newStore()] as const;
  // The two stores have the same IDs, because two platforms can use the same IDs.
  await search.replaceProducts(stores[0], [product("1", "Red hat"), product("2", "Red scarf")]);
  await search.replaceProducts(stores[1], [product("1", "Blue hat")]);
  await soon(() => find(stores[0], "hat"), ["1"]);
  await soon(() => find(stores[1], "hat"), ["1"]);
  expect(await find(stores[0], "blue")).toEqual([]);
  expect(await find(stores[1], "red")).toEqual([]);
  for (const id of ["*", "", "_all", `${stores[0]},${stores[1]}`, `${stores[0].slice(0, 8)}*`]) {
    await expect(find(id, "hat"), id).rejects.toThrow();
  }

  await search.deleteStore(stores[0]);
  await soon(async () => (await indexesOf(stores[0])).length, 0, 30_000);
  await expect(find(stores[0], "hat")).rejects.toThrow();
  expect(await find(stores[1], "hat")).toEqual(["1"]);
});

/** Each index that has the ID of the store in its name. */
const indexesOf = async (store: string) =>
  (await engine.request("GET", "/_cat/indices")).split("\n").filter((line) => line.includes(store));

/** Searches all the time as a shopper does, without a list of all products. Gives each wrong total. */
function watch(store: string, text: string, expected: number) {
  const wrong: string[] = [];
  let count = 0;
  let isActive = true;
  const done = (async () => {
    while (isActive) {
      const query = { text, locale: "en", market: "uk" };
      const found = await search.count(store, query).catch(String);
      count++;
      if (found !== expected) wrong.push(`search ${count} gave ${found}`);
      await sleep(5);
    }
  })();
  return async () => {
    isActive = false;
    await done;
    expect(count).toBeGreaterThan(10);
    expect(wrong).toEqual([]);
  };
}

const LARGE = 6000;
const largeCatalog = () =>
  Array.from({ length: LARGE }, (_, i) => product(`p${i}`, `Common number${i}`));

it("rebuilds an index without an interruption or a lost change", { timeout: 120_000 }, async () => {
  const store = await newStore();
  await search.replaceProducts(store, largeCatalog());
  await soon(async () => (await find(store, "common")).length, LARGE, 60_000);

  const before = await search.liveIndex(store);
  const stop = watch(store, "common", LARGE);
  await search.requestRebuild(store);
  // Changes during the rebuild: the shopper sees each one, and it is also in the new index.
  let changes = 0;
  while ((await search.liveIndex(store)) === before) {
    changes++;
    await catalog.saveProduct(store, product(`p${changes % 50}`, `Common change${changes}`));
    await sleep(20);
  }
  await stop();
  expect(changes).toBeGreaterThan(0);
  await soon(() => find(store, `change${changes}`), [`p${changes % 50}`]);
  expect(await find(store, "common")).toHaveLength(LARGE);
  await soon(async () => (await indexesOf(store)).length, 1);
});

it("continues after a crash during a rebuild", { timeout: 120_000 }, async () => {
  const store = await newStore();
  await search.replaceProducts(store, largeCatalog());
  await soon(async () => (await find(store, "common")).length, LARGE, 60_000);
  const before = await search.liveIndex(store);
  const stop = watch(store, "common", LARGE);

  await search.requestRebuild(store);
  await vi.waitUntil(async () => (await indexesOf(store)).length > 1, {
    timeout: 30_000,
    interval: 5,
  });
  await server.crash();
  expect(await search.liveIndex(store)).toBe(before);
  await catalog.saveProduct(store, product("p1", "Common offline"));
  await server.start();
  await vi.waitUntil(async () => (await search.liveIndex(store)) !== before, { timeout: 60_000 });
  await stop();
  await soon(() => find(store, "offline"), ["p1"]);
  // A part of an index from before the crash does not stay.
  await soon(async () => (await indexesOf(store)).length, 1);
});

it("repairs the index when the engine loses it", { timeout: 60_000 }, async () => {
  const store = await newStore();
  await search.replaceProducts(store, [product("1", "Wool coat")]);
  await soon(() => find(store, "wool"), ["1"]);
  const live = await search.liveIndex(store);
  await engine.request("DELETE", `/${live}`);
  await soon(() => find(store, "wool"), ["1"], 30_000);
});

it("indexes the changes from a time without an engine", { timeout: 90_000 }, async () => {
  const store = await newStore();
  await search.replaceProducts(store, [product("1", "Wool coat")]);
  await soon(() => find(store, "wool"), ["1"]);
  await engine.pause();
  try {
    await catalog.saveProduct(store, product("1", "Silk coat"));
    await sleep(4000);
    expect((await fetch(`${server.url}/healthz`)).ok).toBe(true);
  } finally {
    await engine.resume();
  }
  await soon(() => find(store, "silk"), ["1"], 30_000);
  expect(await find(store, "wool")).toEqual([]);
});

it("writes only IDs, counts and error codes in the log", () => {
  expect(server.log).not.toMatch(/linen|common|wool|silk|scarf/i);
});
