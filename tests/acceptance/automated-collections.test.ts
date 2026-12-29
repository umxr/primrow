// Shopify sends no webhook for a collection when a change of a product moves the product into it or
// out of it. An automated collection operates in this way, for example with "all products with a tag".
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

/** The limit for a change on Shopify. */
const LIMIT_MS = 10_000;
/** The first index of a store. */
const IN_TIME = { timeout: 60_000, interval: 200 };
/** Shopify can calculate the products of an automated collection after it sends the webhook. */
const SHOPIFY_DELAY_MS = 1000;
const [SALE, TAGGED, LARGE] = [1, 2, 3];
/** This collection needs 3 pages for each read. */
const MANY = 600;

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
  const ids = Array.from({ length: MANY + 10 }, (_, index) => index + 1);
  shop = await installShop(server, shopify, "automated.myshopify.com", {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: ids.map((id) => ({ id, title: "Shirt" })),
    collections: [
      { id: SALE, title: "Sale", productIds: [1, 2, 3] },
      { id: TAGGED, title: "Tagged", productIds: [2] },
      { id: LARGE, title: "Large", productIds: ids.slice(0, MANY) },
    ],
  });
  await vi.waitFor(async () => expect(await totalOf(LARGE)).toBe(MANY), IN_TIME);
  await vi.waitFor(async () => expect(await totalOf(SALE)).toBe(3), IN_TIME);
  const rule = {
    collections: [gid("Collection", SALE)],
    boost: [{ filter: "collection", values: [gid("Collection", TAGGED)] }],
  };
  const saved = await shop.send("PUT", "rules/draft", { rules: [rule] });
  const { version } = (await saved.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  await vi.waitFor(async () => expect(await orderOfSale()).toEqual([2, 1, 3]), IN_TIME);
  // The comparison after the import must not find the changes of the tests.
  await sleep(3000);
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

const pathOf = (id: number) => `collections/${encodeURIComponent(gid("Collection", id))}/products`;
const totalOf = async (id: number) => (await shop.get(pathOf(id))).total;
const orderOfSale = async () =>
  (await shop.get(pathOf(SALE))).products.map(({ id }) => Number(id.split("/").pop()));
const pagesOf = (...ids: number[]) =>
  shop.source.collectionPages.filter((id) => ids.includes(id)).length;

/** Changes the product, and some time later the products of the collections that `move` changes. */
async function changeProduct(id: number, move: Record<number, (ids: number[]) => number[]> = {}) {
  const updatedAt = new Date();
  const { store } = shop.source;
  shop.source.store = {
    ...store,
    products: store.products.map((one) => (one.id === id ? { ...one, updatedAt } : one)),
  };
  const payload = { id, updated_at: updatedAt.toISOString() };
  const { status } = await server.sendWebhook(shop.domain, "products/update", payload);
  expect(status).toBe(200);
  await sleep(SHOPIFY_DELAY_MS);
  const { store: next } = shop.source;
  shop.source.store = {
    ...next,
    collections: next.collections.map((one) => {
      const edit = move[one.id];
      return edit ? { ...one, productIds: edit(one.productIds), updatedAt } : one;
    }),
  };
}
const adds = (id: number) => (ids: number[]) => [...ids, id];
const removes = (id: number) => (ids: number[]) => ids.filter((one) => one !== id);

it("gives the rule to a product that enters, and takes it from one that leaves", async () => {
  const isInTime = { timeout: LIMIT_MS - SHOPIFY_DELAY_MS, interval: 100 };
  await changeProduct(3, { [TAGGED]: adds(3) });
  await expect.poll(orderOfSale, isInTime).toEqual([2, 3, 1]);
  await changeProduct(3, { [TAGGED]: removes(3) });
  await expect.poll(orderOfSale, isInTime).toEqual([2, 1, 3]);
}, 60_000);

it("reads a collection only when its products changed, and a large one not for each product", async () => {
  const before = pagesOf(SALE, TAGGED, LARGE);
  await changeProduct(1);
  await sleep(8000);
  expect(pagesOf(SALE, TAGGED, LARGE)).toBe(before);

  // The products go in one after the other, as with a change of many products in Shopify.
  const entering = Array.from({ length: 6 }, (_, index) => MANY + 1 + index);
  for (const id of entering) await changeProduct(id, { [LARGE]: adds(id) });
  await expect
    .poll(() => totalOf(LARGE), { timeout: LIMIT_MS, interval: 100 })
    .toBe(MANY + entering.length);
  expect((pagesOf(LARGE) - before) / 3, "the reads of the full collection").toBeLessThan(6);
}, 60_000);
