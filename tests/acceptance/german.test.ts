// UMA-325: a shopper who writes German finds the products, also with a compound word.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct } from "./shopify-store.ts";

const PRODUCTS: TestProduct[] = [
  { title: "Lederjacke", productType: "Jacken" },
  { title: "Jacke aus Wolle", productType: "Jacken" },
  { title: "Winterhandschuhe", productType: "Handschuhe" },
  { title: "Laufschuhe für den Sommer", productType: "Schuhe" },
  { title: "Blaue Hose", productType: "Hosen" },
  { title: "Stuhl aus Eiche", productType: "Möbel" },
  { title: "Kleiderschrank", productType: "Möbel" },
  { title: "Sommerkleid", productType: "Kleider" },
  { title: "Weiße Kaffeetasse", productType: "Geschirr" },
  { title: "LED Lampe", productType: "Licht" },
  { title: "Gürtel aus Leder", productType: "Accessoires" },
  { title: "Sofa", productType: "Möbel" },
  { title: "Schuhputzmittel", productType: "Pflege" },
].map((product, index) => ({ id: index + 1, ...product }));

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
/** The first store has German as its primary language, and the second one has it as a translation. */
let german: Shop;
let translated: Shop;

async function install(domain: string, locales: string[], products: TestProduct[]) {
  const shop = await installShop(server, shopify, domain, {
    locales: locales.map((locale) => ({ locale, published: true })),
    markets: [{ id: 1, countries: ["DE"], currency: "EUR", rate: 1 }],
    definitions: [],
    products,
    collections: [],
  });
  for (const end = Date.now() + 60_000; ; ) {
    const response = await shop.search("search");
    if (response.ok && ((await response.json()) as { total: number }).total === products.length)
      return shop;
    if (Date.now() > end) throw new Error(`The index is not ready: ${server.log}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
  const english = PRODUCTS.map(
    ({ id, title }): TestProduct => ({
      id,
      title: `Product ${id}`,
      translations: { de: { title } },
    }),
  );
  [german, translated] = await Promise.all([
    install("german.myshopify.com", ["de"], PRODUCTS),
    install("translated.myshopify.com", ["en", "de"], english),
  ]);
}, 180_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

async function idsOf(shop: Shop, path: string, q: string, more: Parameters = {}) {
  const { products, partial } = await shop.get(path, { q, locale: "de", ...more });
  // A partial answer or a typing error hides that the rules do not know a word.
  expect(partial, q).toBeUndefined();
  return products.map(({ id }) => Number(id.split("/").at(-1)));
}
const search = (q: string, more?: Parameters) => idsOf(german, "search", q, more);
const sorted = (ids: number[]) => ids.toSorted((a, b) => a - b);

describe("the forms of a word", () => {
  it.each([
    ["jacken", [1, 2]],
    ["hosen", [5]],
    ["blaue hosen", [5]],
    ["blau", [5]],
    ["stühle", [6]],
    ["Stuehle", [6]],
    ["stuhle", [6]],
    ["weisse tassen", [9]],
    ["weiß", [9]],
    ["sofas", [12]],
    ["guertel", [11]],
  ])("%s", async (q, expected) => {
    expect(sorted(await search(q))).toEqual(expected);
  });

  it("does not need the small words of a sentence", async () => {
    expect(await search("die jacke mit wolle")).toEqual([2]);
    expect(await search("einen stuhl und eiche")).toEqual([6]);
  });

  it("does not make one word of leather and of a LED", async () => {
    // The shopper can continue to write "led", so the products of leather can come after it.
    expect((await search("led"))[0]).toBe(10);
    expect(sorted(await search("leder"))).not.toContain(10);
  });
});

describe("a compound word", () => {
  it.each([
    ["jacke", [1, 2]],
    ["leder jacke", [1]],
    ["lederjacken", [1]],
    ["schrank", [7]],
    ["kaffee tassen", [9]],
    ["tasse", [9]],
    ["wolljacke", [2]],
    ["ledergürtel", [11]],
  ])("%s", async (q, expected) => {
    expect(sorted(await search(q))).toEqual(expected);
  });

  it("is what its last word tells, if this is not a different product", async () => {
    expect(await search("schuhe"), "gloves are not shoes").toEqual([4]);
    expect(await search("handschuhe")).toEqual([3]);
    expect((await search("kleid"))[0], "a wardrobe is not a dress").toBe(8);
  });

  it("has its last word in the suggestions too", async () => {
    const complete = async (q: string) => sorted(await idsOf(german, "autocomplete", q));
    expect(await complete("jack")).toEqual([1, 2]);
    expect(await complete("lederj")).toEqual([1]);
    expect(await complete("stüh")).toEqual([6]);
    expect(await complete("schuhe")).toEqual([4]);
  });
});

it("has the same rules for a translation", async () => {
  for (const [q, expected] of [
    ["jacken", [1, 2]],
    ["stuehle", [6]],
    ["leder jacke", [1]],
    ["schuhe", [4]],
  ] as const) {
    expect(sorted(await idsOf(translated, "search", q)), q).toEqual(expected);
  }
});

it("uses a rule and a synonym of the merchant for each form of a word", async () => {
  const draft = {
    rules: [{ name: "Leather", queries: ["Jacke"], pin: [gid("Product", 11)] }],
    synonyms: [{ words: ["Sofa", "Couch"] }],
  };
  const saved = await german.send("PUT", "rules/draft", draft);
  expect(saved.status, await saved.clone().text()).toBe(200);
  const { version } = (await saved.json()) as { version: number };
  expect((await german.send("POST", "rules/publish", { version })).status).toBe(200);
  await expect
    .poll(() => search("jacken"), { timeout: 20_000 })
    .toEqual(expect.arrayContaining([11, 1, 2]));
  expect(await search("sofas")).toEqual([12]);
  expect(await search("couch")).toEqual([12]);
});
