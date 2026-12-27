// UMA-335: a search accepts the usual forms of a word and typing errors, and it can complete a word.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct } from "./shopify-store.ts";

const DOMAIN = "words.myshopify.com";
const market = gid("Market", 1);

/** The number of each product is its place in this list, and the first one is 1. */
const PRODUCTS: Omit<TestProduct, "id">[] = [
  { title: "Linen shirt", vendor: "Example", translations: { fr: { title: "Chemise en lin" } } },
  { title: "Running shoes" },
  { title: "Men's summer jacket" },
  { title: "Women's summer jacket" },
  { title: "Winter boots" },
  { title: "Model boat" },
  { title: "Cotton T-shirt" },
  { title: "Espresso cup", description: "<p>For a Caf&eacute;&nbsp;or a bar &amp; grill</p>" },
  { title: "Crème brûlée dish" },
  { title: "Red scarf" },
  { title: "Blue scarf", variants: [{ value: "WX-48213", price: 5 }] },
  { title: "Green scarf", variants: [{ value: "WX-48214", price: 1 }] },
  { title: "The Complete Snowboard" },
  { title: "Party dress", translations: { fr: { title: "Robe nouvel an" } } },
  { title: "Wool dress", translations: { fr: { title: "Robe nouvel hiver" } } },
  { title: "Snowboard bag" },
  { title: "Kettlebell 16 kg" },
  { title: "Water bottle 750ml" },
  { title: "Case for Phone 15" },
  { title: "Sunscreen SPF50" },
  { title: "Rope 10.5 mm" },
  { title: "Fleece top", variants: [{ value: "2XL", price: 5 }] },
];

type Results = { products: { id: string; title: string }[]; total: number; partial?: true };

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
let key: string;

const read = (endpoint: string, parameters: Record<string, string>) =>
  fetch(
    `${server.url}/v1/${endpoint}?${new URLSearchParams({ key, market, locale: "en", ...parameters })}`,
  );
async function idsOf(endpoint: string, parameters: Record<string, string>) {
  const response = await read(endpoint, parameters);
  expect(response.status, JSON.stringify(parameters)).toBe(200);
  const { products, partial } = (await response.json()) as Results;
  // Products with only some of the words are in partial.test.ts.
  return partial ? [] : products.map(({ id }) => Number(id.split("/").at(-1)));
}
/** The best product is first. */
const search = (q: string, more: Record<string, string> = {}) => idsOf("search", { q, ...more });
const complete = (q: string, more: Record<string, string> = {}) =>
  idsOf("autocomplete", { q, ...more });
const sorted = async (ids: Promise<number[]>) => (await ids).toSorted((a, b) => a - b);

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url);
  await server.start();
  shopify.addShop(DOMAIN, {
    locales: [
      { locale: "en", published: true },
      { locale: "fr", published: true },
    ],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: PRODUCTS.map((product, index) => ({
      id: index + 1,
      ...product,
      ...(product.variants && { option: { name: "Code" } }),
    })),
    collections: [],
  });
  expect((await server.openApp(DOMAIN)).status).toBe(200);
  const body = JSON.stringify({ type: "public", name: "Storefront" });
  const created = await server.asMerchant(DOMAIN, "/v1/keys", { method: "POST", body });
  key = ((await created.json()) as { key: string }).key;
  // `expect.poll` does not work in the setup.
  for (const end = Date.now() + 60_000; ; ) {
    const response = await read("search", {});
    if (response.ok && ((await response.json()) as Results).total === PRODUCTS.length) break;
    if (Date.now() > end) throw new Error(`The index is not ready: ${server.log}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

describe("the forms of a word", () => {
  it.each([
    ["linen shirts", [1]],
    ["running shoe", [2]],
    ["winter boot", [5]],
    ["cafe", [8]],
    ["café grill", [8]],
    ["creme brulee", [9]],
    ["tshirt", [7]],
    ["t-shirts", [7]],
  ])("%s", async (q, expected) => {
    expect(await search(q)).toEqual(expected);
  });

  it.each(["men's jacket", "men’s jackets", "mens jacket", "men jacket"])(
    "%s does not find the jacket for women",
    async (q) => {
      expect(await search(q)).toEqual([3]);
    },
  );

  it("ignores the small words of a sentence, but finds a small word alone", async () => {
    expect(await search("a jacket for the summer")).toHaveLength(2);
    expect(await search("the")).toEqual([13]);
  });

  it("uses the rules of English only for English", async () => {
    // "an" is a small word in English and a year in French.
    expect(await search("nouvel an", { locale: "fr" })).toEqual([14]);
    // The vendor has no translation.
    expect(await search("chemise example", { locale: "fr" })).toEqual([1]);
    expect(await search("shoes", { locale: "fr" }), "a missing translation").toEqual([2]);
  });
});

describe("a typing error", () => {
  it.each([
    ["shrit", [1, 7]],
    ["linnen shirt", [1]],
    ["snowbord", [13, 16]],
    ["complete snowbaord", [13]],
    ["jaket", [3, 4]],
    ["expresso cup", [8]],
  ])("%s", async (q, expected) => {
    expect(await sorted(search(q))).toEqual(expected);
  });

  it("shows only the exact words when a product has them", async () => {
    expect(await search("boat")).toEqual([6]);
    expect(await search("boot")).toEqual([5]);
    expect(await search("boot", { sort: "price_asc" })).toEqual([5]);
  });

  it("does not change a number, a code or a short word", async () => {
    expect(await search("WX-48213")).toEqual([11]);
    expect(await search("48213")).toEqual([11]);
    expect(await search("SKU-12-0")).toEqual([12]);
    for (const q of ["WX-48215", "48215", "SKU-99-0", "rod scarf", "xyzzy", "linen qwerty"]) {
      expect(await search(q), q).toEqual([]);
    }
  });
});

// UMA-352: shoppers and merchants write "16 kg" and "16kg".
describe("a number with letters", () => {
  it.each([
    ["kettlebell 16 kg", [17]],
    ["16KG kettlebell", [17]],
    ["750 ml bottle", [18]],
    ["750ml bottle", [18]],
    ["phone15 case", [19]],
    ["spf 50 sunscreen", [20]],
    ["spf50", [20]],
    ["10.5mm rope", [21]],
    ["fleece 2 xl", [22]],
  ])("%s", async (q, expected) => {
    expect(await search(q)).toEqual(expected);
  });

  it("is not a different number, and not its letters alone", async () => {
    for (const q of ["6kg kettlebell", "kettlebell 1 6kg", "75 ml bottle", "50ml", "fleece xl"]) {
      expect(await search(q), q).toEqual([]);
    }
  });

  it("completes it after each letter", async () => {
    for (const [text, number] of [
      ["kettlebell 16kg", 17],
      ["bottle 750 ml", 18],
      ["phone15", 19],
      ["sunscreen spf 50", 20],
    ] as const) {
      for (let length = 3; length <= text.length; length++) {
        const q = text.slice(0, length);
        expect(await complete(q, { limit: "20" }), q).toContain(number);
      }
    }
  });
});

// UMA-365: the shopper sees some products while they write, and wants to see all of them.
describe("an incomplete last word", () => {
  it("finds each product that the autocomplete shows", async () => {
    const texts = [
      "linen sh",
      "red s",
      "case for ph",
      "kettlebell 16",
      "wx-482",
      "16k",
      "creme br",
    ];
    const starts = ["snowboard", "scarf", "summer", "women"].flatMap((word) =>
      Array.from(word, (_, at) => word.slice(0, at + 1)),
    );
    for (const text of [...texts, ...starts]) {
      const [shown, found] = [await complete(text, { limit: "20" }), await search(text)];
      expect(shown.length, text).toBeGreaterThan(0);
      expect(found, text).toEqual(expect.arrayContaining(shown));
    }
  });

  it("is only the last word, and does not permit a missing word", async () => {
    expect(await search("snowb bag")).toEqual([]);
    expect(await search("linen boo")).toEqual([]);
    expect(await search("chem", { locale: "fr" })).toEqual([1]);
    expect(await search("snowbaord b"), "an error in a complete word").toEqual([16]);
  });
});

describe("the autocomplete", () => {
  it("finds the product after each letter", async () => {
    for (const title of ["running shoes", "Linen shirt", "Men's summer jacket", "crème brûlée"]) {
      const number = PRODUCTS.findIndex((product) =>
        product.title.toLowerCase().startsWith(title.toLowerCase()),
      );
      for (let length = 1; length <= title.length; length++) {
        const q = title.slice(0, length);
        expect(await complete(q, { limit: "20" }), q).toContain(number + 1);
      }
    }
  });

  it("completes only the last word, and each other word must be in the product", async () => {
    expect(await complete("linen sh")).toEqual([1]);
    expect(await complete("lin shirt")).toEqual([]);
    expect(await sorted(complete("snowb"))).toEqual([13, 16]);
    expect(await complete("WX-4821", { limit: "1" })).toHaveLength(1);
    expect(await sorted(complete("WX-4821"))).toEqual([11, 12]);
    expect(await complete("chem", { locale: "fr" })).toEqual([1]);
    expect(await complete("snowbaord b"), "an error in a complete word").toEqual([16]);
    expect(await complete("qwerty")).toEqual([]);
  });

  it("gives the same product cards as the search, and refuses a wrong request", async () => {
    const [found, completed] = await Promise.all(
      [read("search", { q: "linen shirt" }), read("autocomplete", { q: "linen shirt" })].map(
        async (response) => (await (await response).json()) as Results,
      ),
    );
    expect(completed).toEqual({ products: found?.products });
    for (const wrong of [{}, { q: " " }, { q: "a", limit: "21" }, { q: "a", market: "" }]) {
      const response = await read("autocomplete", wrong as Record<string, string>);
      expect(response.status, JSON.stringify(wrong)).toBe(400);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    }
    for (const q of ['"', "sock AND (", "*", "\\", "\0", "🧦"]) {
      expect((await read("autocomplete", { q })).status, q).toBe(200);
    }
    const { paths } = (await (await fetch(`${server.url}/openapi.json`)).json()) as {
      paths: Record<string, { get?: { responses: object } }>;
    };
    expect(Object.keys(paths["/v1/autocomplete"]?.get?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "400", "401", "429", "503"]),
    );
  });
});
