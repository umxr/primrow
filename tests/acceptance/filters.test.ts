// UMA-344: a shopper filters the products of a search and of a collection.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShop, type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct } from "./shopify-store.ts";

const DOMAIN = "filters.myshopify.com";
const britain = gid("Market", 1);
/** Each price is two times the price in Britain. */
const canada = gid("Market", 2);

const shirt = { option: { name: "Color" }, secondOption: "Size" };
const french = (key: string, value: string) => ({ fr: { [key]: value } });

const PRODUCTS: TestProduct[] = [
  {
    id: 1,
    title: "Linen shirt",
    vendor: "Marlow & Co, Ltd",
    productType: "Shirts",
    translations: french("product_type", "Chemises"),
    tags: ["summer", "new"],
    option: { name: "Color", translations: french("name", "Couleur") },
    secondOption: "Size",
    // No variant is red and M.
    variants: [
      { value: "Red", second: "S", price: 20, translations: french("name", "Rouge") },
      { value: "Blue", second: "M", price: 20 },
    ],
    metafields: {
      "custom.material": { value: "Linen", translations: french("value", "Lin") },
      "custom.uses": { value: '["beach","office"]' },
      "custom.weight": { value: "150" },
      "custom.organic": { value: "true" },
    },
  },
  {
    id: 2,
    title: "Cotton shirt",
    vendor: "Northfell",
    productType: "Shirts",
    tags: ["summer"],
    ...shirt,
    // The red M is expensive.
    variants: [
      { value: "Red", second: "M", price: 80 },
      { value: "Red", second: "S", price: 20 },
    ],
    metafields: {
      "custom.material": { value: "Cotton" },
      "custom.uses": { value: '["office"]' },
      "custom.weight": { value: "200" },
      "custom.organic": { value: "false" },
    },
  },
  {
    id: 3,
    title: "Wool shirt",
    vendor: "Northfell",
    productType: "Shirts",
    tags: ["winter"],
    ...shirt,
    // A shopper cannot buy the red M.
    variants: [
      { value: "Red", second: "M", price: 20, isSoldOut: true },
      { value: "Red", second: "L", price: 20 },
    ],
    // No number is between 2 and 8.
    metafields: { "custom.widths": { value: "[1,9]" } },
  },
  {
    id: 4,
    title: "Silk shirt",
    vendor: "Marlow & Co, Ltd",
    productType: "Shirts",
    tags: ["new"],
    ...shirt,
    variants: [{ value: "Red", second: "M", price: 19.9 }],
    metafields: { "custom.widths": { value: "[4,20]" } },
  },
  {
    id: 5,
    title: "Wool scarf",
    productType: "Scarves",
    variants: [{ value: "Default Title", price: 35, isSoldOut: true }],
    metafields: { "custom.weight": { value: "80.5" } },
  },
  // It is only in the search.
  {
    id: 6,
    title: "Silk skirt",
    option: { name: "Color" },
    variants: [{ value: "Red", price: 90 }],
  },
];
const IN_COLLECTION = [5, 4, 3, 2, 1];

type Results = { products: { id: string }[]; total: number };
type Parameters = Record<string, string | string[]>;

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
let key: string;
let shop: FalseShop;

function read(path: string, parameters: Parameters) {
  const all = Object.entries({ key, market: britain, locale: "en", ...parameters });
  const pairs = all.flatMap(([name, values]) => [values].flat().map((value) => [name, value]));
  return fetch(`${server.url}/v1/${path}?${new URLSearchParams(pairs)}`);
}
const COLLECTION = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;

async function idsOf(path: string, parameters: Parameters) {
  const response = await read(path, parameters);
  expect(response.status, JSON.stringify(parameters)).toBe(200);
  const { products, total } = (await response.json()) as Results;
  if (!parameters.limit) expect(total).toBe(products.length);
  return products.map(({ id }) => Number(id.split("/").at(-1)));
}
const search = async (parameters: Parameters) =>
  (await idsOf("search", parameters)).toSorted((a, b) => a - b);

/** Compares the result of the search and of the collection. */
async function expectProducts(parameters: Parameters, expected: number[]) {
  expect(await search(parameters)).toEqual(expected);
  const inCollection = IN_COLLECTION.filter((id) => expected.includes(id));
  expect(await idsOf(COLLECTION, parameters), "the order of the merchant").toEqual(inCollection);
}

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url);
  await server.start();
  shop = shopify.addShop(DOMAIN, {
    locales: [
      { locale: "en", published: true },
      { locale: "fr", published: true },
    ],
    markets: [
      { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
      { id: 2, countries: ["CA"], currency: "CAD", rate: 2 },
    ],
    definitions: [
      { key: "custom.material", type: "single_line_text_field", isPublic: true },
      { key: "custom.uses", type: "list.single_line_text_field", isPublic: true },
      { key: "custom.weight", type: "number_decimal", isPublic: true },
      { key: "custom.widths", type: "list.number_integer", isPublic: true },
      { key: "custom.organic", type: "boolean", isPublic: true },
    ],
    products: PRODUCTS,
    collections: [{ id: 1, title: "Clothes", productIds: IN_COLLECTION }],
  });
  expect((await server.openApp(DOMAIN)).status).toBe(200);
  const body = JSON.stringify({ type: "public", name: "Storefront" });
  const created = await server.asMerchant(DOMAIN, "/v1/keys", { method: "POST", body });
  key = ((await created.json()) as { key: string }).key;
  // `expect.poll` does not work in the setup.
  const count = async (path: string) => {
    const response = await read(path, {});
    return response.ok ? ((await response.json()) as Results).total : 0;
  };
  for (const end = Date.now() + 60_000; ; ) {
    const counts = [await count("search"), await count(COLLECTION)];
    if (counts[0] === PRODUCTS.length && counts[1] === IN_COLLECTION.length) break;
    if (Date.now() > end) throw new Error(`The index is not ready: ${server.log}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

describe("one filter", () => {
  it.each<[string, Parameters, number[]]>([
    ["vendor", { "filter.vendor": "Northfell" }, [2, 3]],
    ["vendor with a comma", { "filter.vendor": "Marlow & Co, Ltd" }, [1, 4]],
    ["product type", { "filter.type": "Scarves" }, [5]],
    ["tag", { "filter.tag": "summer" }, [1, 2]],
    ["option", { "filter.option.Size": "M" }, [1, 2, 3, 4]],
    ["metafield", { "filter.metafield.custom.material": "Linen" }, [1]],
    ["metafield with a list", { "filter.metafield.custom.uses": "office" }, [1, 2]],
    ["metafield with true or false", { "filter.metafield.custom.organic": "false" }, [2]],
    ["available", { "filter.available": "true" }, [1, 2, 3, 4, 6]],
    ["lowest price", { "filter.price.min": "80" }, [2, 6]],
    ["highest price", { "filter.price.max": "19.90" }, [4]],
    ["lowest number", { "filter.number.custom.weight.min": "150" }, [1, 2]],
    ["highest number", { "filter.number.custom.weight.max": "80.5" }, [5]],
    ["unknown value", { "filter.vendor": "Unknown" }, []],
    ["unknown option", { "filter.option.Unknown": "Red" }, []],
    ["unknown metafield", { "filter.metafield.unknown": "Linen" }, []],
    // The name of an option and its value stay two parts.
    ["name with a different end", { "filter.option.Color=Red": "S" }, []],
  ])("%s", async (_, parameters, expected) => {
    await expectProducts(parameters, expected);
  });
});

describe("two or more filters", () => {
  it("accepts one of the values of the same filter", async () => {
    await expectProducts({ "filter.vendor": ["Northfell", "Marlow & Co, Ltd"] }, [1, 2, 3, 4]);
    await expectProducts({ "filter.option.Color": ["Blue", "Green"] }, [1]);
    await expectProducts({ "filter.tag": ["winter", "new"] }, [1, 3, 4]);
    await expectProducts({ "filter.metafield.custom.material": ["Linen", "Cotton"] }, [1, 2]);
  });

  it("needs all of the different filters", async () => {
    await expectProducts({ "filter.vendor": "Marlow & Co, Ltd", "filter.tag": "summer" }, [1]);
    await expectProducts(
      { "filter.metafield.custom.uses": "office", "filter.metafield.custom.organic": "true" },
      [1],
    );
    await expectProducts(
      { "filter.type": "Shirts", "filter.option.Color": "Red", "filter.price.min": "50" },
      [2],
    );
  });

  it("finds one variant that has all options, the price, and that a shopper can buy", async () => {
    const redM = { "filter.option.Color": "Red", "filter.option.Size": "M" };
    await expectProducts(redM, [2, 3, 4]);
    await expectProducts({ ...redM, "filter.price.max": "50" }, [3, 4]);
    await expectProducts({ ...redM, "filter.available": "true" }, [2, 4]);
    await expectProducts({ ...redM, "filter.price.max": "50", "filter.available": "true" }, [4]);
    await expectProducts({ "filter.option.Size": "M", "filter.available": "true" }, [1, 2, 4]);
    // The prices 20 and 80 are not one price between them.
    await expectProducts({ "filter.price.min": "30", "filter.price.max": "70" }, [5]);
    await expectProducts({ "filter.price.min": "30", "filter.available": "true" }, [2, 6]);
  });

  it("finds one number that is between the two limits", async () => {
    const limits = {
      "filter.number.custom.widths.min": "2",
      "filter.number.custom.widths.max": "8",
    };
    await expectProducts(limits, [4]);
  });
});

it("uses the prices of the market of the shopper", async () => {
  await expectProducts({ market: canada, "filter.price.max": "39.80" }, [4]);
  await expectProducts({ market: canada, "filter.price.min": "160" }, [2, 6]);
  await expectProducts(
    { market: canada, "filter.option.Size": "M", "filter.price.max": "40" },
    [1, 3, 4],
  );
});

it("finds the same products for one address in each language", async () => {
  for (const locale of ["en", "fr", "de"]) {
    await expectProducts(
      { locale, "filter.option.Color": "Red", "filter.option.Size": "S" },
      [1, 2],
    );
    await expectProducts({ locale, "filter.type": "Shirts" }, [1, 2, 3, 4]);
    await expectProducts({ locale, "filter.metafield.custom.material": "Linen" }, [1]);
  }
});

it("filters with a text, an order and pages", async () => {
  expect(await search({ q: "shirt", "filter.vendor": "Northfell" })).toEqual([2, 3]);
  expect(await search({ q: "shrit", "filter.vendor": "Northfell" }), "a typing error").toEqual([
    2, 3,
  ]);
  const sorted = { "filter.option.Color": "Red", sort: "price_asc" };
  expect((await idsOf("search", sorted))[0]).toBe(4);
  expect((await idsOf("search", sorted)).at(-1)).toBe(6);
  const page = { ...sorted, limit: "1", page: "5" };
  expect(await idsOf("search", page)).toEqual([6]);
  expect(await idsOf(COLLECTION, { "filter.option.Color": "Red", limit: "2", page: "2" })).toEqual([
    2, 1,
  ]);
});

it("does not show products for a different word because of a filter", async () => {
  expect(await search({ q: "skirt" })).toEqual([6]);
  // "Skirt" is "shirt" with one typing error, but the store has skirts.
  expect(await search({ q: "skirt", "filter.vendor": "Northfell" })).toEqual([]);
  expect(await search({ q: "skirt", "filter.option.Color": "Red" })).toEqual([6]);
});

it("refuses a filter that it does not know, and values that are not possible", async () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => `Value ${index}`);
  const filters = (count: number) =>
    Object.fromEntries(many(count).map((name) => [`filter.option.${name}`, "x"]));
  expect((await read("search", { "filter.vendor": many(50) })).status).toBe(200);
  expect((await read("search", filters(10))).status).toBe(200);

  for (const wrong of [
    { "filter.colour": "Red" },
    { "filter.": "Red" },
    { filter: "Red" },
    { "filter.option.": "Red" },
    { "filter.option": "Red" },
    { "filter.metafield.": "Red" },
    { "filter.vendor": "" },
    { "filter.vendor.x": "Red" },
    { "filter.price": "10" },
    { "filter.price.min": "cheap" },
    { "filter.price.min": "" },
    { "filter.price.min": "-1" },
    { "filter.price.min": "Infinity" },
    { "filter.price.min": ["1", "2"] },
    { "filter.price.min": "20", "filter.price.max": "10" },
    { "filter.number.custom.weight": "10" },
    { "filter.number.min": "10" },
    { "filter.number.custom.weight.min": "heavy" },
    // It can mean "all products" or "only products that are sold out".
    { "filter.available": "false" },
    { "filter.vendor": many(51) },
    filters(11),
  ] as Parameters[]) {
    for (const path of ["search", COLLECTION]) {
      const response = await read(path, wrong);
      expect(response.status, `${path} ${JSON.stringify(wrong)}`).toBe(400);
      const [name = ""] = Object.keys(wrong);
      const { error } = (await response.json()) as { error: string };
      if (Object.keys(wrong).length === 1) expect(error).toContain(name);
    }
  }
  // The autocomplete has no filters, and it must not ignore one.
  expect((await read("autocomplete", { q: "sh", "filter.vendor": "Northfell" })).status).toBe(400);
});

it("tells a merchant which filters the products have", async () => {
  const path = "/v1/filters/available";
  const answer = await server.asMerchant(DOMAIN, path);
  expect(answer.status).toBe(200);
  const { filters } = (await answer.json()) as { filters: { name: string }[] };
  const names = filters.map(({ name }) => name);
  expect(names).toEqual([
    ...["vendor", "type", "tag", "available", "price"],
    ...["option.Color", "option.Size"],
    ...["metafield.custom.material", "metafield.custom.organic", "metafield.custom.uses"],
    ...["number.custom.weight", "number.custom.widths"],
  ]);
  // The merchant can save each of them.
  const init = { method: "PUT", body: JSON.stringify({ rules: [], filters }) };
  expect((await server.asMerchant(DOMAIN, "/v1/rules/draft", init)).status).toBe(200);
  const shopper = await fetch(server.url + path, { headers: { authorization: `Bearer ${key}` } });
  expect(shopper.status).toBe(403);
});

it("describes the filters in the API description", async () => {
  const { paths } = (await (await fetch(`${server.url}/openapi.json`)).json()) as {
    paths: Record<string, { get?: { parameters: { name: string }[] } }>;
  };
  for (const path of ["/v1/search", "/v1/collections/{id}/products"]) {
    const names = paths[path]?.get?.parameters.map(({ name }) => name);
    expect(names).toEqual(
      expect.arrayContaining(["filter.vendor", "filter.available", "filter.price.min"]),
    );
  }
});

it("follows a change of a variant", { timeout: 30_000 }, async () => {
  const parameters = { "filter.option.Color": "Red", "filter.option.Size": "XL" };
  await expectProducts(parameters, []);
  const updatedAt = new Date();
  shop.store = {
    ...shop.store,
    products: shop.store.products.map((product) =>
      product.id === 3
        ? { ...product, updatedAt, variants: [{ value: "Red", second: "XL", price: 20 }] }
        : product,
    ),
  };
  const payload = {
    id: 3,
    admin_graphql_api_id: gid("Product", 3),
    updated_at: updatedAt.toISOString(),
  };
  expect((await server.sendWebhook(DOMAIN, "products/update", payload)).status).toBe(200);
  await expect.poll(() => search(parameters), { timeout: 10_000, interval: 200 }).toEqual([3]);
  await expectProducts({ "filter.option.Size": "L" }, []);
});
