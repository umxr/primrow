// UMA-349: a merchant tells which words mean the same.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct } from "./shopify-store.ts";

/** A change of the merchant must be visible in this time. */
const IN_TIME = { timeout: 10_000, interval: 200 };

/** The words of the public API. */
type Synonym = { words: string[] } | { from: string[]; to: string[] };
type RuleSet = { rules?: unknown[]; synonyms?: unknown };

const PRODUCTS: TestProduct[] = [
  { id: 1, title: "Leather sofa", vendor: "Marlow", french: "Canapé en cuir" },
  { id: 2, title: "Velvet couch", vendor: "Oakes", french: "Divan en velours" },
  { id: 3, title: "Running shoe", vendor: "Oakes" },
  { id: 4, title: "Canvas trainer", vendor: "Marlow" },
  { id: 5, title: "Sofa bed", vendor: "Oakes", french: "Canapé-lit" },
  { id: 6, title: "Blue settee", vendor: "Marlow" },
  { id: 7, title: "Cushion", vendor: "Oakes", description: "<p>For your sofa</p>" },
  { id: 8, title: "Garden chair", vendor: "Marlow" },
].map(({ french, ...product }) => ({
  ...product,
  variants: [{ value: "Default Title", price: 10 }],
  ...(french && { translations: { fr: { title: french } } }),
}));

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "synonyms.myshopify.com", {
    locales: ["en", "fr"].map((locale) => ({ locale, published: true })),
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: PRODUCTS,
    collections: [],
  });
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

it("has an index of the store", { timeout: 60_000 }, async () => {
  const total = async () => ((await (await shop.search("search")).json()) as Results).total;
  await expect.poll(total, { timeout: 30_000 }).toBe(PRODUCTS.length);
});

/** Products with only some of the words are in partial.test.ts. */
const idsOf = ({ products, partial }: Results) =>
  partial ? [] : products.map(({ id }) => Number(id.split("/").pop()));

async function save(content: RuleSet): Promise<number> {
  const saved = await shop.send("PUT", "rules/draft", { rules: [], ...content });
  expect(saved.status, await saved.clone().text()).toBe(200);
  return ((await saved.json()) as { version: number }).version;
}
const useSynonyms = (...synonyms: Synonym[]) => save({ synonyms });
/** The search of the merchant, who sees the draft immediately. */
async function find(q: string, parameters: Parameters = {}) {
  const all = { q, rules: "draft", ...parameters };
  const results = await shop.get("search", all, shop.secretKey);
  expect(results.total).toBe(results.products.length);
  return idsOf(results);
}
const complete = async (q: string) =>
  idsOf(await shop.get("autocomplete", { q, rules: "draft" }, shop.secretKey));

describe("a synonym", () => {
  it("operates in both directions, and a better place of the word is first", async () => {
    await useSynonyms({ words: ["sofa", "couch"] });
    // The title with the word of the shopper, the title with the other word, then the description.
    expect(await find("sofa")).toEqual([1, 5, 2, 7]);
    expect(await find("couch")).toEqual([2, 1, 5, 7]);
    expect(await find("chair")).toEqual([8]);
  });

  it("operates in one direction", async () => {
    await useSynonyms({ from: ["settee"], to: ["sofa", "couch"] });
    expect((await find("settee")).toSorted()).toEqual([1, 2, 5, 6, 7]);
    expect((await find("settee"))[0]).toBe(6);
    expect(await find("sofa")).toEqual([1, 5, 7]);
  });

  it("needs the other words of the shopper", async () => {
    await useSynonyms({ words: ["sofa", "couch"] });
    expect(await find("velvet sofa")).toEqual([2]);
    expect(await find("couch in leather")).toEqual([1]);
    expect(await find("blue sofa")).toEqual([]);
  });

  it("can have more than one word", async () => {
    await useSynonyms({ words: ["trainer", "running shoe"] });
    expect(await find("trainer")).toEqual([4, 3]);
    expect(await find("running shoe")).toEqual([3, 4]);
    expect(await find("canvas running shoe")).toEqual([4]);
    expect(await find("running trainer")).toEqual([3]);
    // Only the full text is a synonym, with its words in their order.
    expect(await find("running")).toEqual([3]);
    expect(await find("shoe running")).toEqual([3]);
  });

  it("does not make a chain", async () => {
    await useSynonyms({ words: ["sofa", "couch"] }, { words: ["couch", "settee"] });
    expect(await find("sofa")).toEqual([1, 5, 2, 7]);
    expect((await find("couch")).toSorted()).toEqual([1, 2, 5, 6, 7]);
    expect((await find("settee")).toSorted()).toEqual([2, 6]);
  });

  it("finds products for a word that no product has", async () => {
    // Without the synonym, "chais" is a typing error of "chair".
    await useSynonyms({ from: ["davenport", "chais"], to: ["sofa"] });
    expect(await find("davenport")).toEqual([1, 5, 7]);
    expect(await find("chais")).toEqual([1, 5, 7]);
    await useSynonyms({ words: ["davenport", "chesterfield"] });
    expect(await find("davenport")).toEqual([]);
  });

  it("is equal with different capital letters, accents and hyphens, and in the plural", async () => {
    await useSynonyms({ words: ["Sofas", "Lazy-Boy", "Méridienne"] }, { words: ["shoe", "boots"] });
    for (const q of ["lazyboy", "LAZY-BOYS", "meridiennes", "SOFA", "sofa’s"]) {
      expect(await find(q), q).toEqual([1, 5, 7]);
    }
    for (const q of ["boot", "boots", "Boot’s"]) expect(await find(q), q).toEqual([3]);
  });

  it("operates in each language of the store", async () => {
    await useSynonyms({ words: ["canapé", "divan"] });
    expect((await find("canape", { locale: "fr" })).toSorted()).toEqual([1, 2, 5]);
    expect((await find("divan", { locale: "fr" })).toSorted()).toEqual([1, 2, 5]);
  });

  it("operates together with a typing error in a different word", async () => {
    await useSynonyms({ words: ["sofa", "couch"] });
    expect(await find("velvte sofa")).toEqual([2]);
    expect(await find("lether couch")).toEqual([1]);
    // An error in the word itself finds the products that have the word.
    expect((await find("soffa")).toSorted()).toEqual([1, 5, 7]);
  });

  it("operates while the shopper writes, when the word is complete", async () => {
    await useSynonyms({ words: ["sofa", "couch"] }, { words: ["trainer", "running shoe"] });
    expect(await complete("sofa")).toEqual([1, 5, 2, 7]);
    expect(await complete("velvet sofa")).toEqual([2]);
    expect(await complete("velvet so")).toEqual([]);
    expect(await complete("sofa vel")).toEqual([2]);
    expect(await complete("canvas running shoe")).toEqual([4]);
  });

  it("counts the products that the shopper gets", async () => {
    await useSynonyms({ words: ["sofa", "couch"] });
    const parameters = { q: "couch", rules: "draft", count: "vendor" };
    const { filters } = await shop.get("search", parameters, shop.secretKey);
    expect(filters).toMatchObject([
      {
        values: [
          { value: "Oakes", count: 3 },
          { value: "Marlow", count: 1 },
        ],
      },
    ]);
    expect(await find("couch", { "filter.vendor": "Marlow" })).toEqual([1]);
  });
});

describe("the rules of the same set", () => {
  const pin = [gid("Product", 8)];

  it("operate for the text of the shopper, and not for its synonyms", async () => {
    await save({ rules: [{ queries: ["sofa"], pin }], synonyms: [{ words: ["sofa", "couch"] }] });
    expect(await find("sofa")).toEqual([8, 1, 5, 2, 7]);
    expect(await find("couch")).toEqual([2, 1, 5, 7]);
  });

  it("make no difference between the singular and the plural of an English word", async () => {
    await save({ rules: [{ queries: ["leather sofas", "boxes"], pin }] });
    for (const q of ["leather sofa", "leather sofas", "Leather Sofa’s"]) {
      expect(await find(q), q).toEqual([8, 1]);
    }
    expect(await find("box")).toEqual([8]);
    // A French word can end with an "s" that is not a plural.
    expect(await find("boxes", { locale: "fr" })).toEqual([8]);
    expect(await find("box", { locale: "fr" })).toEqual([]);
  });

  it("have the same draft and versions as the synonyms", async () => {
    const shoppersFind = async () => idsOf(await shop.get("search", { q: "couch" }));
    const publish = async (version: number) =>
      expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
    const synonyms = [{ words: ["sofa", "couch"] }, { from: ["seat"], to: ["chair"] }];
    const version = await useSynonyms(...synonyms);
    expect(await shoppersFind()).toEqual([2]);
    await publish(version);
    await expect.poll(shoppersFind, IN_TIME).toEqual([2, 1, 5, 7]);

    // A set without synonyms removes them.
    await publish(await save({}));
    await expect.poll(shoppersFind, IN_TIME).toEqual([2]);
    const old = await (await shop.send("GET", `rules/versions/${version}`)).json();
    expect(old).toMatchObject({ rules: [], synonyms });
  });
});

it("refuses synonyms that cannot operate, and keeps the old ones", async () => {
  // This one has exactly as many parts as a text can have.
  await useSynonyms({ words: ["sofa", "couch", "a-b c-d e-f g-h i-j"] });
  const before = await (await shop.send("GET", "rules/draft")).json();
  const many = (length: number) => Array.from({ length }, (_, index) => `word${index}`);
  for (const synonyms of [
    "sofa",
    [{}],
    [{ words: [] }],
    [{ words: ["sofa"] }],
    [{ words: ["sofa", ""] }],
    [{ words: ["sofa", " "] }],
    [{ words: ["sofa", "★"] }],
    [{ words: ["sofa", "\ud800"] }],
    [{ words: ["sofa", "x".repeat(101)] }],
    [{ words: ["sofa", "one two three four five six"] }],
    // One such text uses the space of all other synonyms in a search.
    [{ words: ["sofa", "a-b-c-d-e-f-g-h-i-j-k"] }],
    [{ words: many(12) }],
    [{ from: ["sofa"] }],
    [{ to: ["sofa"] }],
    [{ from: [], to: ["sofa"] }],
    [{ from: ["sofa"], to: [] }],
    [{ words: ["sofa", "couch"], from: ["settee"], to: ["sofa"] }],
    // One text has more than 10 synonyms in all.
    [{ words: ["sofa", ...many(6)] }, { from: ["Sofas"], to: many(12).slice(6) }],
    many(1001).map((word) => ({ words: [word, "sofa"] })),
  ]) {
    const response = await shop.send("PUT", "rules/draft", { rules: [], synonyms });
    expect(response.status, JSON.stringify(synonyms).slice(0, 200)).toBe(400);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/./) });
  }
  expect(await (await shop.send("GET", "rules/draft")).json()).toEqual(before);
});

it("tells the place of each wrong text", async () => {
  const good = { words: ["sofa", "couch"] };
  const synonyms = [good, { words: ["seat", "★"] }, good, { from: ["chair"], to: ["stool", " "] }];
  const response = await shop.send("PUT", "rules/draft", { rules: [], synonyms });
  expect(response.status).toBe(400);
  const { error } = (await response.json()) as { error: string };
  expect(error).toContain("synonyms.1.words.1");
  expect(error).toContain("synonyms.3.to.1");
  expect(error).not.toMatch(/synonyms\.[02]/);
});
