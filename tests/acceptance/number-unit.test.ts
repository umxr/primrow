// UMA-356: the autocomplete finds a number with its unit after each letter, in both spellings.
import { afterAll, beforeAll, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestProduct } from "./shopify-store.ts";

type Item = Omit<TestProduct, "id">;
const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];
/** A small store does not show the fault: the engine tried only 10 words for each letter. */
const others = ["k", "m", "s"].flatMap((first) =>
  LETTERS.flatMap((second) =>
    ["ora", "ine", "utu"].map((end): Item => ({ title: `Poster ${first}${second}${end}` })),
  ),
);
const same = (count: number, item: Item) => Array.from({ length: count }, () => item);
const PRODUCTS: Item[] = [
  { title: "Kettlebell 16 kg" },
  { title: "Bottle 750 ml" },
  { title: "Red T-Shirt" },
  { title: "Rope 16kg" },
  { title: "Pack of 3 men's shirts" },
  { title: "Tube 10.5 mm" },
  { title: "Vitamin D 1000iu" },
  { title: "Case for iPhone 15Pro" },
  { title: "ข้าว 5 กก" },
  { title: "ข้าว 50 กรัม" },
  { title: "หมวก 50 มล" },
  ...same(6, { title: "Pack of 4 socks" }),
  ...same(3, { title: "Pack 46 clips" }),
  ...same(6, { title: "Hiking Boots", productType: "Boots", tags: ["10"] }),
  ...same(3, { title: "Box for 10 boots", productType: "Storage" }),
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

it("finds both spellings", async () => {
  for (const q of ["16kg", "16 kg"]) {
    const titles = await titlesOf("search", q);
    expect(titles.toSorted(), q).toEqual(["Kettlebell 16 kg", "Rope 16kg"]);
  }
});

it.each([
  ["16k", "Kettlebell 16 kg"],
  ["16 k", "Rope 16kg"],
  ["kettlebell 16k", "Kettlebell 16 kg"],
  ["750m", "Bottle 750 ml"],
  ["750ml", "Bottle 750 ml"],
  ["t-s", "Red T-Shirt"],
  ["3m", "Pack of 3 men's shirts"],
  ["3men", "Pack of 3 men's shirts"],
  ["10.5m", "Tube 10.5 mm"],
  // The number of these products has letters.
  ["d1000", "Vitamin D 1000iu"],
  ["iphone15", "Case for iPhone 15Pro"],
])("completes %s", async (q, title) => {
  expect(await titlesOf("autocomplete", q)).toContain(title);
});

it("does not complete a different number, a different unit or two words without a number", async () => {
  for (const q of ["6k", "16m", "50m", "kettlebell 1 6k", "posterkaora"]) {
    expect(await titlesOf("autocomplete", q), q).toEqual([]);
  }
});

it("needs each part of a word that the engine cuts, for example in Thai", async () => {
  expect(await titlesOf("autocomplete", "ข้าว 5กก")).toEqual(["ข้าว 5 กก"]);
  expect(await titlesOf("autocomplete", "หมวก 5กก")).toEqual([]);
});

it("keeps the products with the exact number first", async () => {
  for (const [q, title] of [
    ["pack of 4", "Pack of 4 socks"],
    ["10 boots", "Hiking Boots"],
  ] as const) {
    expect((await titlesOf("autocomplete", q)).slice(0, 6), q).toEqual(Array(6).fill(title));
  }
});
