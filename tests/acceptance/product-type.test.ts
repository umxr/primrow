// UMA-354: a search for a type of product shows this type before its accessories.
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct } from "./shopify-store.ts";

const typeOf = (productType: string, german: string) => ({
  productType,
  translations: { de: { product_type: german } },
});
/** The number of each product is its place in this list, and the first one is 1. */
const PRODUCTS: Omit<TestProduct, "id">[] = [
  { title: "Snowboard boots", ...typeOf("Snowboard Boots", "Boardschuhe"), tags: ["winter"] },
  { title: "Snowboard bindings", ...typeOf("Snowboard Parts", "Teile"), tags: ["winter"] },
  {
    title: "All mountain freestyle snowboard with a soft nose",
    ...typeOf("Snowboards", "Bretter"),
  },
  {
    title: "Tall leather ankle boots with a zip",
    ...typeOf("Boots", "Stiefel"),
    tags: ["winter"],
  },
  { title: "T-shirt bag", ...typeOf("Bags", "Taschen") },
  { title: "Long organic cotton t-shirt with a round neck", ...typeOf("T-Shirts", "Hemden") },
  { title: "Bretter Reiniger", ...typeOf("Care", "Pflege") },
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
  shop = await installShop(server, shopify, "type.myshopify.com", {
    locales: [
      { locale: "en", published: true },
      { locale: "de", published: true },
    ],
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
it("has an index of the store", { timeout: 60_000 }, async () => {
  const total = async () => {
    const response = await shop.search("search");
    return response.ok ? ((await response.json()) as Results).total : 0;
  };
  await expect.poll(total, { timeout: 60_000 }).toBe(PRODUCTS.length);
});

it.each([
  ["snowboard", [3, 1, 2]],
  ["snowboards", [3, 1, 2]],
  ["snowboard boots", [1]],
  // The type is one of the words.
  ["winter boots", [4, 1]],
  ["t-shirt", [6, 5]],
  ["t shirt", [6, 5]],
  ["tshirt", [6, 5]],
  // Typing errors
  ["snowbord", [3, 1, 2]],
  ["wintr boots", [4, 1]],
])("%s", async (q, expected) => {
  expect(idsOf(await shop.get("search", { q }))).toEqual(expected);
});

it("uses the type in the language of the shopper", async () => {
  expect(idsOf(await shop.get("search", { q: "Bretter", locale: "de" }))).toEqual([3, 7]);
  // A shopper can also use the words of the default language.
  expect(idsOf(await shop.get("search", { q: "snowboards", locale: "de" }))[0]).toBe(3);
});

it("gives the same order in the autocomplete", async () => {
  expect(idsOf(await shop.get("autocomplete", { q: "snowboard" }))[0]).toBe(3);
  expect(idsOf(await shop.get("autocomplete", { q: "winter boots" }))).toEqual([4, 1]);
});

it("puts the rules of the merchant and the sort order first", async () => {
  expect(idsOf(await shop.get("search", { q: "winter boots", sort: "price_asc" }))).toEqual([1, 4]);
  const rules = [{ queries: ["winter boots"], boost: [{ products: [gid("Product", 1)] }] }];
  const saved = await shop.send("PUT", "rules/draft", { rules });
  expect(saved.status, await saved.clone().text()).toBe(200);
  const q = { q: "winter boots", rules: "draft" };
  expect(idsOf(await shop.get("search", q, shop.secretKey))).toEqual([1, 4]);
});
