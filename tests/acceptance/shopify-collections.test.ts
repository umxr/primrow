// UMA-332: a large collection does not use up the queries that Shopify permits.
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Catalog, CatalogDriver } from "./catalog-driver.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import type { ComparisonDriver } from "./shopify-changes.test.ts";
import type { ShopifyDriver } from "./shopify-import.test.ts";
import { type FalseShop, type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestCollection } from "./shopify-store.ts";

/** The driver of `packages/shopify` is also a `TimeDriver`. */
export interface TimeDriver {
  /** Work of the shop that waits for a later time becomes due as if these minutes passed. */
  passTime(databaseUrl: string, shop: string, minutes: number): Promise<void>;
}

const TEST_MS = 120_000;
const LIMIT_MS = 10_000;
const DOMAIN = "large.myshopify.com";
/** Shopify does not count more than 25,000, so this collection can also have 250,000 products. */
const COUNT = 26_000;
const PAGES = COUNT / 250;
const LARGE = 1;
const SMALL = 2;
const context = { locale: "en", market: gid("Market", 1) };

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let catalog: Catalog;
let driver: ShopifyDriver & ComparisonDriver & TimeDriver;
let shop: FalseShop;
let storeId: string;

async function load<T>(path: string): Promise<T> {
  const file = new URL(`../../packages/${path}/src/acceptance-driver.ts`, import.meta.url);
  if (!existsSync(file)) throw new Error(`The part does not exist: no packages/${path}`);
  return (await import(file.href)).driver;
}

/** `expect.poll` does not work in the setup. */
async function waitUntil(description: string, isTrue: () => Promise<boolean>, timeout = LIMIT_MS) {
  const end = Date.now() + timeout;
  while (!(await isTrue().catch(() => false))) {
    if (Date.now() > end) throw new Error(`Not in ${timeout} ms: ${description}`);
    await sleep(50);
  }
}

const waitForImport = () =>
  waitUntil(
    "the import is done",
    async () =>
      ((await (await server.readImport(DOMAIN)).json()) as { state: string }).state === "done",
    60_000,
  );
const compare = () => driver.requestComparison(database.url, DOMAIN, "recent");
const readCollection = (id: number) =>
  catalog.readCollection(storeId, gid("Collection", id), context);
const pagesOf = (id: number) => shop.collectionPages.filter((each) => each === id).length;

function setCollection(id: number, change: (old: TestCollection) => Partial<TestCollection>) {
  shop.store = {
    ...shop.store,
    collections: shop.store.collections.map((old) =>
      old.id === id ? { ...old, ...change(old), updatedAt: new Date() } : old,
    ),
  };
}

beforeAll(async () => {
  [database, shopify] = await Promise.all([startPostgres(), startFalseShopify()]);
  server = await createPrimrowServer(database.url, shopify.url);
  await server.start();
  driver = await load<ShopifyDriver & ComparisonDriver & TimeDriver>("shopify");
  catalog = await (await load<CatalogDriver>("core")).open(database.url);

  const ids = Array.from({ length: COUNT }, (_, index) => index + 1);
  shop = shopify.addShop(DOMAIN, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: ids.map((id) => ({ id, title: `Product ${id}` })),
    collections: [
      { id: LARGE, title: "All", productIds: ids.slice(0, -1) },
      { id: SMALL, title: "New", productIds: [1] },
    ],
  });
  expect((await server.openApp(DOMAIN)).status).toBe(200);
  await waitForImport();
  storeId = await driver.findStoreId(database.url, DOMAIN);
  // The first look at the fixed prices can start an import.
  let { length } = shop.operations;
  for (;;) {
    await compare();
    await sleep(2000);
    await waitForImport();
    if (shop.operations.length === length) break;
    length = shop.operations.length;
  }
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([catalog?.close(), server?.crash(), shopify?.close()]);
  await database?.stop();
});

it("reads a small collection after each comparison, and a large one less frequently", {
  timeout: TEST_MS,
}, async () => {
  // On Shopify, a change of one product changes the time of each collection that contains it.
  setCollection(LARGE, ({ productIds }) => ({ productIds: [...productIds, COUNT] }));
  for (const id of [2, 3, 4]) {
    setCollection(LARGE, () => ({}));
    setCollection(SMALL, ({ productIds }) => ({ productIds: [...productIds, id] }));
    await compare();
    await waitUntil(
      `the new member ${id} of the small collection`,
      async () => (await readCollection(SMALL))?.productIds.includes(gid("Product", id)) ?? false,
    );
    await sleep(1000);
  }
  // Three comparisons are 15 minutes of a real shop.
  expect(pagesOf(LARGE), "at most one read of the large collection").toBeLessThanOrEqual(PAGES);

  await driver.passTime(database.url, DOMAIN, 60);
  await waitUntil(
    "the new member of the large collection",
    async () => (await readCollection(LARGE))?.productIds.length === COUNT,
    30_000,
  );
});

it("follows a change that the merchant makes to a large collection immediately", {
  timeout: TEST_MS,
}, async () => {
  const pages = pagesOf(LARGE);
  setCollection(LARGE, () => ({ title: "Everything" }));
  // The merchant changes it while it waits after a comparison.
  await compare();
  await sleep(1000);
  shop.latency = 10;
  const { status } = await server.sendWebhook(DOMAIN, "collections/update", {
    id: LARGE,
    admin_graphql_api_id: gid("Collection", LARGE),
  });
  expect(status).toBe(200);
  await waitUntil("a part of the read", async () => pagesOf(LARGE) - pages > PAGES / 2);
  shop.throttled = 1;
  await waitUntil(
    "the new title",
    async () => (await readCollection(LARGE))?.title === "Everything",
    30_000,
  );
  expect(pagesOf(LARGE) - pages, "a refused query does not start the read again").toBe(PAGES);
});
