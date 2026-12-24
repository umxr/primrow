// UMA-336: a storefront knows the country of a shopper, but not the ID of a market.
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";

const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [
    { id: 1, countries: ["DE", "FR", "IT"], currency: "EUR", rate: 2 },
    // On Shopify, the most specific market wins, so a shopper in Germany is not in the market above.
    { id: 2, countries: ["DE"], currency: "EUR", rate: 3 },
    { id: 3, countries: ["GB", "IE"], currency: "GBP", rate: 1 },
    { id: 4, countries: ["JP"], currency: "JPY", rate: 100, isActive: false },
  ],
  backupRegion: "GB",
  definitions: [],
  products: [
    { id: 1, title: "Red shirt", variants: [{ value: "Default Title", price: 10 }] },
    { id: 2, title: "Blue shirt", notIn: [2], variants: [{ value: "Default Title", price: 10 }] },
  ],
  collections: [{ id: 1, title: "All", productIds: [1, 2] }],
};
const COLLECTION = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;

let database: TestDatabase;
let engine: TestEngine;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;
/** The backup region of this store is in no active market. */
let other: Shop;

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    startOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "country.myshopify.com", STORE);
  other = await installShop(server, shopify, "other.myshopify.com", {
    ...STORE,
    backupRegion: "JP",
  });
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});
it("has an index of both stores", { timeout: 60_000 }, async () => {
  for (const one of [shop, other]) {
    const total = async () =>
      ((await (await one.search("search", { market: gid("Market", 3) })).json()) as Results).total;
    await expect.poll(total, { timeout: 30_000 }).toBe(2);
  }
});

/** Without a market, as a storefront that knows only the country. */
const inCountry = (country: string, path = "search", more: Parameters = {}, one = shop) =>
  one.get(path, { market: [], country, ...more });
const inMarket = (id: number, path = "search", more: Parameters = {}) =>
  shop.get(path, { market: gid("Market", id), ...more });
const priceOf = (results: Results) =>
  (results.products[0] as { price?: { min: string; currency: string } }).price;

it("gives the products and the prices of the market of the country", async () => {
  for (const [country, market, price] of [
    ["FR", 1, { min: "20.00", currency: "EUR" }],
    ["DE", 2, { min: "30.00", currency: "EUR" }],
    ["GB", 3, { min: "10.00", currency: "GBP" }],
    ["IE", 3, { min: "10.00", currency: "GBP" }],
    // Some services give small letters.
    ["fr", 1, { min: "20.00", currency: "EUR" }],
  ] as const) {
    const results = await inCountry(country, "search", { q: "shirt" });
    expect(results, country).toEqual(await inMarket(market, "search", { q: "shirt" }));
    expect(priceOf(results), country).toMatchObject(price);
    expect(results.total, country).toBe(market === 2 ? 1 : 2);
  }
});

it("operates in each list for shoppers, together with the filters and the counts", async () => {
  const filters = { "filter.price.min": "25", count: ["available", "price"] };
  for (const [path, more] of [
    ["search", { sort: "price_asc", ...filters }],
    ["autocomplete", { q: "shi" }],
    [COLLECTION, filters],
  ] as const) {
    const results = await inCountry("DE", path, more);
    expect(results, path).toEqual(await inMarket(2, path, more));
    expect(results.products, path).toHaveLength(1);
  }
});

it("gives the market of the backup region to a country without a market", async () => {
  // A market that is not active has no shoppers. "XX" and "T1" come from services that do not know
  // the country.
  for (const country of ["US", "JP", "XX", "T1"]) {
    expect(await inCountry(country), country).toEqual(await inMarket(3));
  }
  const refused = await other.search("search", { market: [], country: "US" });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: expect.stringContaining("country") });
  expect((await inCountry("FR", "search", {}, other)).total).toBe(2);
});

it("needs one of the two parameters, and refuses a wrong country", async () => {
  for (const parameters of [
    { market: [] },
    { market: gid("Market", 1), country: "FR" },
    { market: [], country: ["FR", "DE"] },
    ...["", "F", "FRA", "F R", "france", "é1", "*"].map((country) => ({ market: [], country })),
  ]) {
    for (const path of ["search", "autocomplete", COLLECTION]) {
      const response = await shop.search(path, { q: "shirt", ...parameters });
      expect(response.status, `${path} ${JSON.stringify(parameters)}`).toBe(400);
      expect(await response.json()).toEqual({ error: expect.stringMatching(/./) });
    }
  }
});
