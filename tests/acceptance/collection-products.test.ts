// UMA-334: a collection page shows its products in the order of the merchant or by price.
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShop, type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct } from "./shopify-store.ts";

const TEST_MS = 120_000;
/** The limit for a change on Shopify. */
const LIMIT_MS = 10_000;
const britain = gid("Market", 1);
const canada = gid("Market", 2);
const LARGE = 3000;

type Results = {
  products: { id: string; title: string; price?: { min: string; currency: string } }[];
  total: number;
  page: number;
};

let database: TestDatabase;
let engine: TestEngine;
let shopify: FalseShopify;
let server: PrimrowServer;

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    startOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url);
  await server.start();
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

let shopCount = 0;
/** Each collection is a list of product IDs in the order of the merchant. */
async function installShop(products: TestProduct[], collections: Record<number, number[]>) {
  const domain = `collections-${++shopCount}.myshopify.com`;
  const shop: FalseShop = shopify.addShop(domain, {
    locales: [
      { locale: "en", published: true },
      { locale: "fr", published: true },
    ],
    markets: [
      { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
      { id: 2, countries: ["CA"], currency: "CAD", rate: 2 },
    ],
    definitions: [],
    products,
    collections: Object.entries(collections).map(([id, productIds]) => ({
      id: Number(id),
      title: `Collection ${id}`,
      productIds,
    })),
  });
  expect((await server.openApp(domain)).status).toBe(200);
  const body = JSON.stringify({ type: "public", name: "Storefront" });
  const created = await server.asMerchant(domain, "/v1/keys", { method: "POST", body });
  const { key } = (await created.json()) as { key: string };

  const read = (id: number | string, parameters: Record<string, string> = {}) => {
    const all = { key, market: britain, locale: "en", ...parameters };
    const collection = encodeURIComponent(typeof id === "number" ? gid("Collection", id) : id);
    return fetch(`${server.url}/v1/collections/${collection}/products?${new URLSearchParams(all)}`);
  };
  const list = async (id: number | string, parameters?: Record<string, string>) => {
    const response = await read(id, parameters);
    expect(response.status).toBe(200);
    return (await response.json()) as Results;
  };
  const idsOf = async (id: number | string, parameters?: Record<string, string>) =>
    (await list(id, parameters)).products.map(({ id }) => Number(id.split("/").at(-1)));

  const send = async (topic: string, id: number, updatedAt?: Date) => {
    const payload = {
      id,
      admin_graphql_api_id: gid(topic.startsWith("collections") ? "Collection" : "Product", id),
      ...(updatedAt && { updated_at: updatedAt.toISOString() }),
    };
    expect((await server.sendWebhook(domain, topic, payload)).status).toBe(200);
  };
  async function setCollection(id: number, productIds: number[]) {
    const updatedAt = new Date();
    const { store } = shop;
    const old = store.collections.find((each) => each.id === id);
    shop.store = {
      ...store,
      collections: [
        ...store.collections.filter((each) => each !== old),
        { id, title: `Collection ${id}`, productIds, updatedAt },
      ],
    };
    await send(old ? "collections/update" : "collections/create", id, updatedAt);
  }
  async function removeCollection(id: number) {
    const { store } = shop;
    shop.store = { ...store, collections: store.collections.filter((each) => each.id !== id) };
    await send("collections/delete", id);
  }
  async function setProduct(product: TestProduct) {
    const updatedAt = new Date();
    const { store } = shop;
    shop.store = {
      ...store,
      products: store.products.map((each) =>
        each.id === product.id ? { ...product, updatedAt } : each,
      ),
    };
    await send("products/update", product.id, updatedAt);
  }

  for (const [id, { length }] of Object.entries(collections)) {
    await expect
      .poll(async () => ((await (await read(Number(id))).json()) as Results).total, {
        timeout: 60_000,
      })
      .toBe(length);
  }
  return { read, list, idsOf, setCollection, removeCollection, setProduct };
}

const named = (id: number, price: number, more: Partial<TestProduct> = {}): TestProduct => ({
  id,
  title: `Product ${id}`,
  variants: [{ value: "Default Title", price }],
  ...more,
});

it("shows the order of the merchant, and follows each change of it", {
  timeout: TEST_MS,
}, async () => {
  const shop = await installShop(
    [
      named(1, 30),
      named(2, 10, { translations: { fr: { title: "Produit 2" } } }),
      named(3, 20),
      named(4, 40),
      named(5, 5),
    ],
    { 1: [4, 2, 1, 3], 2: [3, 4] },
  );
  const { idsOf, list, setCollection, removeCollection, setProduct } = shop;
  expect(await idsOf(1)).toEqual([4, 2, 1, 3]);
  expect(await idsOf(2), "each collection has its own order").toEqual([3, 4]);
  expect(await list(1, { market: canada, locale: "fr", limit: "1", page: "2" })).toMatchObject({
    products: [
      { id: gid("Product", 2), title: "Produit 2", price: { min: "20", currency: "CAD" } },
    ],
    total: 4,
    page: 2,
  });

  const becomes = (id: number, expected: number[], description: string) =>
    expect
      .poll(() => idsOf(id), { timeout: LIMIT_MS, interval: 200, message: description })
      .toEqual(expected);
  await setCollection(1, [3, 4, 2, 1]);
  await becomes(1, [3, 4, 2, 1], "the last product moves to the top");
  await setCollection(1, [3, 5, 4, 1]);
  await becomes(1, [3, 5, 4, 1], "one product goes away, and a different one comes");
  await setCollection(1, [1, 4, 5, 3]);
  await becomes(1, [1, 4, 5, 3], "the opposite order");
  await setCollection(3, [5, 1]);
  await becomes(3, [5, 1], "a new collection");
  // A save of the product must keep its place.
  await setProduct(named(4, 1, { title: "Changed" }));
  await expect
    .poll(async () => (await list(1)).products[1]?.title, { timeout: LIMIT_MS })
    .toBe("Changed");
  expect(await idsOf(1)).toEqual([1, 4, 5, 3]);
  await removeCollection(1);
  await becomes(1, [], "the collection does not exist now");
  expect(await idsOf(2)).toEqual([3, 4]);
});

it("sorts by price, shows only the products of the market, and gives each product one time", {
  timeout: TEST_MS,
}, async () => {
  const ids = Array.from({ length: 60 }, (_, index) => index + 1);
  const order = ids.toReversed();
  const { idsOf, list, read } = await installShop(
    ids.map((id) => named(id, 1 + (id % 7), id === 10 ? { notIn: [2] } : {})),
    { 1: order },
  );
  const readAll = async (parameters: Record<string, string>) => {
    const pages: number[][] = [];
    for (const page of ["1", "2", "3"]) {
      pages.push(await idsOf(1, { limit: "25", page, ...parameters }));
    }
    return pages.flat();
  };
  expect(await readAll({})).toEqual(order);
  expect(await readAll({ market: canada })).toEqual(order.filter((id) => id !== 10));
  for (const [sort, direction] of [
    ["price_asc", 1],
    ["price_desc", -1],
  ] as const) {
    const found = await readAll({ sort });
    expect(new Set(found).size).toBe(60);
    const prices = found.map((id) => 1 + (id % 7));
    expect(prices).toEqual(prices.toSorted((a, b) => direction * (a - b)));
  }

  // A shopper can have an old link to a collection.
  expect(await list(99)).toEqual({ products: [], total: 0, page: 1 });
  expect((await list("x")).total).toBe(0);
  for (const wrong of [{ sort: "relevance" }, { page: "0" }, { limit: "1000" }, { market: "" }]) {
    const response = await read(1, wrong as Record<string, string>);
    expect(response.status, JSON.stringify(wrong)).toBe(400);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  }
  expect((await read(1, { key: "pk_wrong" })).status).toBe(401);

  const { paths } = (await (await fetch(`${server.url}/openapi.json`)).json()) as {
    paths: Record<string, { get?: { responses: object } }>;
  };
  const route = paths["/v1/collections/{id}/products"]?.get;
  expect(Object.keys(route?.responses ?? {})).toEqual(
    expect.arrayContaining(["200", "400", "401", "429", "503"]),
  );
});

it("writes only some documents when one product of a large collection moves", {
  timeout: TEST_MS,
}, async () => {
  const ids = Array.from({ length: LARGE }, (_, index) => index + 1);
  const { idsOf, setCollection } = await installShop(
    ids.map((id) => named(id, 10)),
    { 1: ids },
  );
  /** All documents that the engine wrote since its start. */
  const countWrites = async () =>
    (
      JSON.parse(await engine.request("GET", "/_stats/indexing")) as {
        _all: { primaries: { indexing: { index_total: number } } };
      }
    )._all.primaries.indexing.index_total;
  /** The import can still have changes for the engine. */
  async function waitForQuiet() {
    for (let last = -1, now = await countWrites(); last !== now; now = await countWrites()) {
      last = now;
      await sleep(3000);
    }
  }
  await waitForQuiet();

  let order = ids;
  // The usual actions: a new favorite at the top, one to the middle, and one that goes away.
  for (const next of [
    [LARGE, ...ids.slice(0, -1)],
    [LARGE, ...ids.slice(1, 1500), 1, ...ids.slice(1500, -1)],
    [LARGE, ...ids.slice(1, 1500), ...ids.slice(1500, -1)],
  ]) {
    const before = await countWrites();
    order = next;
    await setCollection(1, order);
    await expect
      .poll(() => idsOf(1, { limit: "100", page: "16" }), { timeout: LIMIT_MS, interval: 200 })
      .toEqual(order.slice(1500, 1600));
    await waitForQuiet();
    expect((await countWrites()) - before).toBeLessThan(20);
    expect(await idsOf(1, { limit: "3" })).toEqual(order.slice(0, 3));
  }
});
