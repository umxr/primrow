// Shopify sends no webhook for a collection when a change of a product moves the product into it or
// out of it. An automated collection operates in this way, for example with "all products with a tag".
// This test uses the real times, because a test with shorter ones cannot tell that they are wrong.
// The tests of `packages/shopify` have the other cases, with short times.
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

/** The limit from the time when Shopify moves the product. */
const LIMIT_MS = 10_000;
/** The first index of a store. */
const IN_TIME = { timeout: 60_000, interval: 200 };
/** We measured 32 to 44 seconds between a change of a product and its move on a real store. */
const [FAST_MS, SLOW_MS] = [33_000, 43_500];
const [SALE, TAGGED] = [1, 2];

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
  shop = await installShop(server, shopify, "automated.myshopify.com", {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: "Shirt" })),
    collections: [
      { id: SALE, title: "Sale", productIds: [1, 2, 3] },
      { id: TAGGED, title: "Tagged", productIds: [2] },
    ],
  });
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
/** Changes the product, and some time later the products of the automated collection. */
async function changeProduct(id: number, delay: number, move: (ids: number[]) => number[]) {
  const updatedAt = new Date();
  const { store } = shop.source;
  shop.source.store = {
    ...store,
    products: store.products.map((one) => (one.id === id ? { ...one, updatedAt } : one)),
  };
  const payload = { id, updated_at: updatedAt.toISOString() };
  const { status } = await server.sendWebhook(shop.domain, "products/update", payload);
  expect(status).toBe(200);
  await sleep(delay);
  const { store: next } = shop.source;
  shop.source.store = {
    ...next,
    collections: next.collections.map((one) =>
      one.id === TAGGED ? { ...one, productIds: move(one.productIds), updatedAt: new Date() } : one,
    ),
  };
}

it("gives the rule to a product that enters, and takes it from one that leaves", async () => {
  const isInTime = { timeout: LIMIT_MS, interval: 100 };
  const slow = changeProduct(2, SLOW_MS, (ids) => ids.filter((id) => id !== 2));
  await changeProduct(3, FAST_MS, (ids) => [...ids, 3]);
  await expect.poll(orderOfSale, isInTime).toEqual([2, 3, 1]);
  await slow;
  await expect.poll(orderOfSale, isInTime).toEqual([3, 1, 2]);
}, 90_000);
