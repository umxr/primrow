// UMA-353: a sentence with a word that no product has still finds the products with the other words.
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct } from "./shopify-store.ts";

/** The number of each product is its place in this list, and the first one is 1. */
const PRODUCTS: Omit<TestProduct, "id">[] = [
  { title: "Laptop backpack", productType: "Bags" },
  { title: "Wool hat", productType: "Hats", description: "Warm on cold days" },
  { title: "Warm gloves", productType: "Gloves" },
  { title: "Running shoes", productType: "Shoes", description: "Made for the road" },
  { title: "Red lamp", productType: "Lamps" },
];

let database: TestDatabase;
let engine: TestEngine;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    startOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "partial.myshopify.com", {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: PRODUCTS.map((product, index) => ({ id: index + 1, ...product })),
    collections: [],
  });
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

const idsOf = ({ products }: Results) => products.map(({ id }) => Number(id.split("/").at(-1)));
/** Also gives "some" when the answer says that its products do not have all words. */
async function search(q: string, more: Parameters = {}, key?: string) {
  const answer = (await shop.get("search", { q, ...more }, key)) as Results & { partial?: boolean };
  expect(answer.total, q).toBe(answer.products.length);
  return [...idsOf(answer), ...(answer.partial ? ["some"] : [])];
}

it("has an index of the store", { timeout: 60_000 }, async () => {
  const total = async () => {
    const response = await shop.search("search");
    return response.ok ? ((await response.json()) as Results).total : 0;
  };
  await expect.poll(total, { timeout: 60_000 }).toBe(PRODUCTS.length);
});

it.each([
  ["backpack for school", [1, "some"]],
  // The gloves have fewer of the words.
  ["a warm hat for winter", [2, "some"]],
  ["shoes to run on the road", [4, "some"]],
  ["bagpack for school", [1, "some"]],
  ["scholo backpack", [1, "some"]],
])("%s", async (q, expected) => {
  expect(await search(q)).toEqual(expected);
  expect(await search(q, { sort: "price_asc" })).toEqual(expected);
});

it("says nothing when the products have all words", async () => {
  expect(await search("warm hat")).toEqual([2]);
  expect(await search("wram hat")).toEqual([2]);
  expect(await search("")).toHaveLength(PRODUCTS.length);
});

it("finds nothing when less than half of the words are in a product", async () => {
  for (const q of ["qwerty", "red carpet made of silk", "winter school"]) {
    expect(await search(q), q).toEqual([]);
  }
});

it("does not use fewer words because of a filter", async () => {
  expect(await search("a warm hat for winter", { "filter.type": "Hats" })).toEqual([2, "some"]);
  expect(await search("a warm hat for winter", { "filter.type": "Gloves" })).toEqual([]);
  // One product has all words, also with an error, but the filter excludes it.
  for (const q of ["warm hat", "wram hat"]) {
    expect(await search(q, { "filter.type": "Gloves" }), q).toEqual([]);
  }
});

it("counts the values of the same products", async () => {
  const { filters } = await shop.get("search", { q: "a warm hat for winter", count: "type" });
  expect(filters?.[0]?.values).toMatchObject([{ value: "Hats", count: 1 }]);
});

it("obeys the rules of the merchant", async () => {
  const rules = [
    { queries: ["backpack for school"], pin: [gid("Product", 5)] },
    { queries: ["warm hat"], hide: [{ products: [gid("Product", 2)] }] },
  ];
  const saved = await shop.send("PUT", "rules/draft", { rules });
  expect(saved.status, await saved.clone().text()).toBe(200);
  const inDraft = (q: string) => search(q, { rules: "draft" }, shop.secretKey);
  expect(await inDraft("backpack for school")).toEqual([5, 1, "some"]);
  expect(await inDraft("warm hat"), "the merchant does not want the other products").toEqual([]);
});

it("does not change the autocomplete", async () => {
  const answer = await shop.get("autocomplete", { q: "backpack for school" });
  expect(answer).toEqual({ products: [] });
});
