// UMA-356: a rare spelling of a number is not worth more, and the autocomplete knows each unit.
import { afterAll, beforeAll, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestProduct } from "./shopify-store.ts";

type Item = Omit<TestProduct, "id">;
const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];
/** A small store does not show these faults: each letter needs many words, and each word a place. */
const others = ["k", "m", "s"].flatMap((first) =>
  LETTERS.flatMap((second) =>
    ["ora", "ine", "utu"].map((end): Item => ({ title: `Poster ${first}${second}${end}` })),
  ),
);
const many = (count: number, item: (word: string) => Item) => LETTERS.slice(0, count).map(item);
const PRODUCTS: Item[] = [
  ...many(20, (word) => ({ title: `iPhone 15 case with a soft edge ${word}ora` })),
  ...many(5, () => ({ title: "Cable for iPhone15", description: "Also fits a thick case" })),
  ...many(5, (word) => ({ title: `iPhone 15 ${word}ora` })),
  ...many(5, (word) => ({ title: `Rope 10mm ${word}ora for the boat` })),
  ...many(20, () => ({ title: "Rope 8 mm", description: "Sold in packs of 10" })),
  { title: "Kettlebell 16 kg" },
  { title: "Bottle 750 ml" },
  { title: "Red T-Shirt" },
  { title: "Rope 16kg" },
  ...others,
];

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;

beforeAll(async () => {
  let engine: { url: string };
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "unit.myshopify.com", {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: PRODUCTS.map((product, index) => ({ id: index + 1, ...product })),
    collections: [],
  });
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

async function titlesOf(path: "search" | "autocomplete", q: string) {
  const { products } = await shop.get(path, { q, limit: "10" });
  return products.map(({ id }) => PRODUCTS[Number(id.split("/").at(-1)) - 1]?.title ?? id);
}

it("has an index of the store", { timeout: 60_000 }, async () => {
  const total = async () => {
    const response = await shop.search("search");
    return response.ok ? ((await response.json()) as Results).total : 0;
  };
  await expect.poll(total, { timeout: 60_000 }).toBe(PRODUCTS.length);
});

it.each([
  ["iphone 15 case", 10, "iPhone 15 case"],
  // The cables also have both words.
  ["iphone 15", 5, "iPhone 15 "],
  ["10 mm rope", 5, "Rope 10mm"],
  ["10mm rope", 5, "Rope 10mm"],
])("%s: the correct products are first", async (q, count, start) => {
  const titles = (await titlesOf("search", q)).slice(0, count);
  expect(titles).toHaveLength(count);
  for (const title of titles) expect(title.startsWith(start), title).toBe(true);
});

it("finds both spellings", async () => {
  for (const q of ["16kg", "16 kg"]) {
    const titles = await titlesOf("search", q);
    expect(titles.toSorted(), q).toEqual(["Kettlebell 16 kg", "Rope 16kg"]);
  }
  const both = await Promise.all(
    ["iphone15 case", "iphone 15 case"].map((q) => shop.get("search", { q })),
  );
  expect(both.map(({ total }) => total)).toEqual([25, 25]);
});

it.each([
  ["16k", "Kettlebell 16 kg"],
  ["16 k", "Rope 16kg"],
  ["kettlebell 16k", "Kettlebell 16 kg"],
  ["750m", "Bottle 750 ml"],
  ["750ml", "Bottle 750 ml"],
  ["t-s", "Red T-Shirt"],
])("completes %s", async (q, title) => {
  expect(await titlesOf("autocomplete", q)).toContain(title);
});

it("does not complete a different number, a different unit or two words without a number", async () => {
  for (const q of ["6k", "16m", "50m", "kettlebell 1 6k", "casewi"]) {
    expect(await titlesOf("autocomplete", q), q).toEqual([]);
  }
});
