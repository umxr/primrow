// UMA-328: a merchant changes the primary language of the store, and shoppers always see correct texts.
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestCollection, TestProduct, TestStore } from "./shopify-store.ts";

const TIMEOUT = { timeout: 60_000 };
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
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

/** The first locale is the primary one. */
const storeIn = (
  locales: string[],
  products: TestProduct[],
  collections: TestCollection[] = [],
): TestStore => ({
  locales: locales.map((locale) => ({ locale, published: true })),
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products,
  collections,
});

const titles = async (shop: Shop, q: string, locale: string) =>
  ((await shop.get("search", { q, locale })).products as unknown as { title: string }[]).map(
    ({ title }) => title,
  );
const stateOf = async ({ domain }: Shop) =>
  ((await (await server.readImport(domain)).json()) as { state: string; reason?: string }).state;

async function install(domain: string, store: TestStore) {
  const shop = await installShop(server, shopify, domain, store);
  await expect
    .poll(async () => (await shop.search("search")).json(), TIMEOUT)
    .toMatchObject({ total: store.products.length });
  return shop;
}
/** Gives the primary language of each index in the engine. */
async function languagesOfIndexes() {
  const response = await fetch(`${engine.url}/primrow-*/_mapping`);
  const indexes = (await response.json()) as Record<
    string,
    { mappings: { _meta: { defaultLocale?: string } } }
  >;
  return Object.values(indexes).map(({ mappings }) => mappings._meta.defaultLocale);
}
/** The next import starts when the merchant opens the app again. */
async function importAgain({ domain }: Shop) {
  expect((await server.uninstall(domain)).status).toBe(200);
  expect((await server.openApp(domain)).status).toBe(200);
}

it("changes from English to German", { timeout: 90_000 }, async () => {
  const collection = { id: 1, productIds: [1, 2] };
  const shop = await install(
    "to-german.myshopify.com",
    storeIn(
      ["en", "de"],
      [
        { id: 1, title: "Boots", translations: { de: { title: "Stiefel" } } },
        { id: 2, title: "Scarf" },
        { id: 3, title: "Berries", translations: { de: { title: "Beeren" } } },
      ],
      [{ ...collection, title: "Winter", translations: { de: { title: "Kälte" } } }],
    ),
  );
  const expectCorrectTexts = async (moment: string) => {
    expect(await titles(shop, "boots", "en"), moment).toEqual(["Boots"]);
    // Only the rules for the English plural find it. "berry" is not the start of "berries", and 3
    // letters are different.
    expect(await titles(shop, "berry", "en"), moment).toEqual(["Berries"]);
    expect(await titles(shop, "stiefel", "de"), moment).toEqual(["Stiefel"]);
    expect(await titles(shop, "scarf", "de"), moment).toEqual(["Scarf"]);
  };
  await expectCorrectTexts("before");

  shop.source.store = storeIn(
    ["de", "en"],
    [
      { id: 1, title: "Stiefel", translations: { en: { title: "Boots" } } },
      { id: 2, title: "Schal", translations: { en: { title: "Scarf" } } },
      { id: 3, title: "Beeren", translations: { en: { title: "Berries" } } },
    ],
    [{ ...collection, title: "Kälte", translations: { en: { title: "Winter" } } }],
  );
  const { length } = shop.source.operations;
  shop.source.isHeld = true;
  await importAgain(shop);
  await expect.poll(() => shop.source.operations.length, TIMEOUT).toBeGreaterThan(length);
  await expectCorrectTexts("while the import reads the products");
  await expect.poll(languagesOfIndexes, TIMEOUT).toEqual(["de"]);
  await expectCorrectTexts("in the new index, before the import saves the products");

  shop.source.isHeld = false;
  await expect.poll(() => stateOf(shop), TIMEOUT).toBe("done");
  await expect.poll(() => titles(shop, "schal", "de"), TIMEOUT).toEqual(["Schal"]);
  expect(await titles(shop, "berry", "en")).toEqual(["Berries"]);
  // A shopper with a language that the store does not have gets the primary one.
  expect(await titles(shop, "stiefel", "fr")).toEqual(["Stiefel"]);
});

it("changes from German to English, with the rules for English words", {
  timeout: 90_000,
}, async () => {
  const products = [{ id: 1, title: "Dried berries" }];
  const shop = await install("to-english.myshopify.com", storeIn(["de"], products));
  expect(await titles(shop, "berry", "en"), "German has no rules for a plural").toEqual([]);

  shop.source.store = storeIn(["en"], products);
  await importAgain(shop);
  await expect.poll(() => stateOf(shop), TIMEOUT).toBe("done");
  await expect.poll(() => titles(shop, "berry", "en"), TIMEOUT).toEqual(["Dried berries"]);
});
