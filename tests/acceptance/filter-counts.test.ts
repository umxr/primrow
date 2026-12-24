// UMA-345: an answer gives the values of the filters with the number of products.
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShop, type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct, type TestStore, type TestVariant } from "./shopify-store.ts";

const britain = gid("Market", 1);
/** Each price is two times the price in Britain. */
const canada = gid("Market", 2);
const COLLECTION = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;
const french = (key: string, value: string) => ({ fr: { [key]: value } });

/** The words of the public API. */
type Value = { value: string; label: string; count: number };
type CountedFilter = {
  filter: string;
  label?: string;
  values?: Value[];
  min?: number;
  max?: number;
};
type Results = { products: { id: string }[]; total: number; filters?: CountedFilter[] };
type Parameters = Record<string, string | string[]>;

const color = { name: "Color", translations: french("name", "Couleur") };
const red = { value: "Red", translations: french("name", "Rouge") };
const PRODUCTS: TestProduct[] = [
  {
    id: 1,
    title: "Linen shirt",
    vendor: "Marlow & Co, Ltd",
    productType: "Shirts",
    translations: french("product_type", "Chemises"),
    tags: ["summer", "new"],
    option: color,
    secondOption: "Size",
    // Two variants are red, and the product counts one time. No variant is red and M.
    variants: [
      { ...red, second: "S", price: 20 },
      { ...red, second: "L", price: 30 },
      { value: "Blue", second: "M", price: 25 },
    ],
    metafields: {
      "custom.material": { value: "Linen", translations: french("value", "Lin") },
      "custom.weight": { value: "150" },
    },
  },
  {
    id: 2,
    title: "Cotton shirt",
    vendor: "Northfell",
    productType: "Shirts",
    translations: french("product_type", "Chemises"),
    tags: ["summer"],
    option: color,
    secondOption: "Size",
    variants: [
      { ...red, second: "M", price: 80 },
      { ...red, second: "S", price: 20, isSoldOut: true },
    ],
    metafields: { "custom.material": { value: "Cotton" }, "custom.weight": { value: "200" } },
  },
  {
    id: 3,
    title: "Wool scarf",
    vendor: "Northfell",
    productType: "Scarves",
    // Another translation of the same color. The usual one wins.
    option: color,
    variants: [{ value: "Red", price: 35, translations: french("name", "Vermeil") }],
    metafields: { "custom.weight": { value: "80.5" } },
  },
  { id: 4, title: "Gift", variants: [{ value: "Default Title", price: 5 }] },
];

/** The same numbers in each run. */
function createRandom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
const random = createRandom(345);
const oneOf = <T>(list: readonly T[]) => list[random(list.length)] as T;
const some = <T>(list: readonly T[], count: number) => [
  ...new Set(Array.from({ length: count }, () => oneOf(list))),
];

/** All values that a random product can have. */
const POSSIBLE = {
  "option.Color": ["Red", "Blue", "Green", "Black"],
  "option.Size": ["S", "M", "L"],
  vendor: ["Marlow", "Northfell", "Oakhurst"],
  type: ["Shirts", "Scarves"],
  tag: ["summer", "winter", "new"],
  "metafield.custom.uses": ["beach", "office", "home"],
} as const;
type Countable = keyof typeof POSSIBLE;
const COUNTABLE = Object.keys(POSSIBLE) as Countable[];
const PRICES = [10, 20, 30, 40, 50];

function randomProduct(id: number): TestProduct {
  const variants: TestVariant[] = some(POSSIBLE["option.Color"], 1 + random(4)).flatMap((value) =>
    some(POSSIBLE["option.Size"], 1 + random(3)).map((second) => ({
      value,
      second,
      price: oneOf(PRICES),
      isSoldOut: random(3) === 0,
    })),
  );
  return {
    id,
    title: oneOf(["Shirt", "Scarf"]),
    vendor: oneOf(POSSIBLE.vendor),
    productType: oneOf(POSSIBLE.type),
    tags: some(POSSIBLE.tag, random(4)),
    option: { name: "Color" },
    secondOption: "Size",
    variants,
    metafields: {
      "custom.uses": {
        value: JSON.stringify(some(POSSIBLE["metafield.custom.uses"], 1 + random(3))),
      },
      "custom.weight": { value: String(random(500)) },
    },
    ...(random(6) === 0 && { notIn: [1] }),
  };
}
const RANDOM_PRODUCTS = Array.from({ length: 120 }, (_, index) => randomProduct(index + 1));

let database: TestDatabase;
let engine: TestEngine;
let shopify: FalseShopify;
let server: PrimrowServer;
let small: Shop;
let large: Shop;

interface Shop {
  domain: string;
  shop: FalseShop;
  read(path: string, parameters: Parameters): Promise<Response>;
  /** Gives the body of a correct answer. */
  get(path: string, parameters: Parameters): Promise<Results>;
}

let requests = 0;
async function installShop(domain: string, products: TestProduct[], inCollection: number[]) {
  const store: TestStore = {
    locales: ["en", "fr"].map((locale) => ({ locale, published: true })),
    markets: [
      { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
      { id: 2, countries: ["CA"], currency: "CAD", rate: 2 },
    ],
    definitions: [
      { key: "custom.material", type: "single_line_text_field", isPublic: true },
      { key: "custom.uses", type: "list.single_line_text_field", isPublic: true },
      { key: "custom.weight", type: "number_decimal", isPublic: true },
    ],
    products,
    collections: [{ id: 1, title: "All", productIds: inCollection }],
  };
  const shop = shopify.addShop(domain, store);
  expect((await server.openApp(domain)).status).toBe(200);
  const body = JSON.stringify({ type: "public", name: "Test" });
  const made = await server.asMerchant(domain, "/v1/keys", { method: "POST", body });
  const { key } = (await made.json()) as { key: string };
  const read = (path: string, parameters: Parameters) => {
    const all = Object.entries({ key, market: britain, locale: "en", ...parameters });
    const pairs = all.flatMap(([name, values]) => [values].flat().map((value) => [name, value]));
    // Each request comes from a different shopper, because one shopper has a limit.
    const address = `10.0.${Math.floor(++requests / 250) % 250}.${requests % 250}`;
    return fetch(`${server.url}/v1/${path}?${new URLSearchParams(pairs)}`, {
      headers: { "x-forwarded-for": address },
    });
  };
  const get = async (path: string, parameters: Parameters) => {
    const response = await read(path, parameters);
    const answer = await response.text();
    expect(response.status, `${JSON.stringify(parameters)} ${answer}`).toBe(200);
    return JSON.parse(answer) as Results;
  };
  return { domain, shop, read, get };
}

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    startOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  small = await installShop("counts.myshopify.com", PRODUCTS, [2, 3]);
  const half = RANDOM_PRODUCTS.filter(({ id }) => id % 2 === 0).map(({ id }) => id);
  large = await installShop("random.myshopify.com", RANDOM_PRODUCTS, half);
}, 300_000);
it("has an index of both stores", { timeout: 60_000 }, async () => {
  const totalOf = async (shop: Shop, path: string) => {
    const response = await shop.read(path, { market: canada });
    return ((await response.json()) as Partial<Results>).total;
  };
  for (const [shop, total, inCollection] of [
    [small, 4, 2],
    [large, 120, 60],
  ] as const) {
    await expect.poll(() => totalOf(shop, "search"), { timeout: 30_000 }).toBe(total);
    await expect.poll(() => totalOf(shop, COLLECTION), { timeout: 30_000 }).toBe(inCollection);
  }
});

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

const count = (value: string, count: number, label = value): Value => ({ value, label, count });

it("counts the products of each value", async () => {
  const names = ["option.Size", "option.Color", "vendor", "type", "tag", "available"];
  const { filters } = await small.get("search", { count: names });
  expect(filters, "in the order of the request, and the most frequent value first").toEqual([
    {
      filter: "filter.option.Size",
      label: "Size",
      values: [count("M", 2), count("S", 2), count("L", 1)],
    },
    { filter: "filter.option.Color", label: "Color", values: [count("Red", 3), count("Blue", 1)] },
    { filter: "filter.vendor", values: [count("Northfell", 2), count("Marlow & Co, Ltd", 1)] },
    { filter: "filter.type", values: [count("Shirts", 2), count("Scarves", 1)] },
    { filter: "filter.tag", values: [count("summer", 2), count("new", 1)] },
    { filter: "filter.available", values: [count("true", 4)] },
  ]);
});

it("gives the lowest and the highest number", async () => {
  const names = ["price", "number.custom.weight"];
  const ranges = async (parameters: Parameters) =>
    (await small.get("search", { count: names, ...parameters })).filters;
  expect(await ranges({})).toEqual([
    { filter: "filter.price", min: 5, max: 80 },
    { filter: "filter.number.custom.weight", min: 80.5, max: 200 },
  ]);
  expect(await ranges({ market: canada }), "the prices of the market").toMatchObject([
    { min: 10, max: 160 },
    {},
  ]);
  expect(
    await ranges({ "filter.option.Color": "Red", "filter.available": "true", q: "shirt" }),
    "only the variants that the other filters permit",
  ).toMatchObject([
    { min: 20, max: 80 },
    { min: 150, max: 200 },
  ]);
  expect(await ranges({ "filter.price.min": "30", "filter.price.max": "35" })).toEqual([
    { filter: "filter.price", min: 5, max: 80 },
    { filter: "filter.number.custom.weight", min: 80.5, max: 150 },
  ]);
  expect(await ranges({ "filter.vendor": "Nobody" }), "no product").toEqual([
    { filter: "filter.price" },
    { filter: "filter.number.custom.weight" },
  ]);
});

it("keeps the other values of a filter that has a selected value", async () => {
  const parameters = { "filter.option.Color": "Blue", count: ["option.Color", "option.Size"] };
  const { total, filters } = await small.get("search", parameters);
  expect(total).toBe(1);
  expect(filters).toMatchObject([
    { values: [count("Red", 3), count("Blue", 1)] },
    { values: [count("M", 1)] },
  ]);
});

it("gives a selected value also when no product has it", async () => {
  const parameters = { "filter.tag": ["winter", "summer"], "filter.vendor": "Marlow & Co, Ltd" };
  const { filters } = await small.get("search", { ...parameters, count: "tag" });
  expect(filters).toMatchObject([
    { values: [count("new", 1), count("summer", 1), count("winter", 0)] },
  ]);
});

it("gives the texts in the language of the shopper, and the values for the address", async () => {
  const names = ["option.Color", "option.Size", "type", "metafield.custom.material"];
  const { filters } = await small.get("search", { locale: "fr", count: names });
  expect(filters).toEqual([
    {
      filter: "filter.option.Color",
      label: "Couleur",
      values: [count("Red", 3, "Rouge"), count("Blue", 1)],
    },
    {
      filter: "filter.option.Size",
      label: "Size",
      values: [count("M", 2), count("S", 2), count("L", 1)],
    },
    { filter: "filter.type", values: [count("Shirts", 2, "Chemises"), count("Scarves", 1)] },
    {
      filter: "filter.metafield.custom.material",
      values: [count("Cotton", 1), count("Linen", 1, "Lin")],
    },
  ]);
});

it("counts the products of a text and of a collection", async () => {
  const vendors = async (path: string, parameters: Parameters) =>
    (await small.get(path, { ...parameters, count: "vendor" })).filters;
  const one = [{ values: [count("Marlow & Co, Ltd", 1), count("Northfell", 1)] }];
  expect(await vendors("search", { q: "shirt" })).toMatchObject(one);
  expect(await vendors("search", { q: "shrit" }), "with a typing error").toMatchObject(one);
  expect(await vendors(COLLECTION, {})).toMatchObject([{ values: [count("Northfell", 2)] }]);
  // The counts belong to all products and not to the page.
  expect(await vendors("search", { q: "shirt", limit: "1", page: "2" })).toMatchObject(one);
});

it("gives no counts when the request does not ask for them", async () => {
  expect(await small.get("search", {})).not.toHaveProperty("filters");
});

it("gives an empty list for a name that no product has", async () => {
  const names = ["option.Nothing", "metafield.custom.nothing", "number.custom.nothing"];
  expect((await small.get("search", { count: names })).filters).toEqual([
    { filter: "filter.option.Nothing", label: "Nothing", values: [] },
    { filter: "filter.metafield.custom.nothing", values: [] },
    { filter: "filter.number.custom.nothing" },
  ]);
});

it("refuses a count that it does not know, and too many counts", async () => {
  const many = Array.from({ length: 11 }, (_, index) => `option.Name ${index}`);
  for (const names of ["secret", "option", "option.", "filter.vendor", "", "Vendor", many]) {
    const response = await small.read("search", { count: names });
    expect(response.status, JSON.stringify(names)).toBe(400);
    const { error } = (await response.json()) as { error: string };
    expect(error).toMatch(/count/);
    expect(error).not.toMatch(/secret/);
  }
  const twice = await small.get("search", { count: ["vendor", "vendor"] });
  expect(twice.filters, "one filter for a name that comes two times").toHaveLength(1);
  expect((await small.read("autocomplete", { q: "shirt", count: "vendor" })).status).toBe(400);
});

/** Each filter for variants has a price or "available" next to it in some of the selections. */
function randomSelection(): Parameters {
  const names = COUNTABLE.filter(() => random(3) === 0);
  const [low = 0, high = 0] = [oneOf(PRICES), oneOf(PRICES)].toSorted((a, b) => a - b);
  return {
    ...Object.fromEntries(
      names.map((name) => [`filter.${name}`, some<string>(POSSIBLE[name], 1 + random(2))]),
    ),
    ...(random(2) === 0 && {
      "filter.price.min": String(low),
      "filter.price.max": String(high),
    }),
    ...(random(2) === 0 && { "filter.available": "true" }),
    ...(random(3) === 0 && { q: "shirt" }),
  };
}

it("gives each count that the shopper gets after the selection of the value", {
  timeout: 120_000,
}, async () => {
  for (let round = 0; round < 60; round++) {
    const selection = randomSelection();
    const path = random(3) === 0 && !selection.q ? COLLECTION : "search";
    const { filters = [] } = await large.get(path, {
      ...selection,
      count: [...COUNTABLE, "available"],
    });
    expect(filters).toHaveLength(COUNTABLE.length + 1);
    const possible = { ...POSSIBLE, available: ["true"] };
    await Promise.all(
      Object.entries(possible).map(async ([name, values], index) => {
        for (const value of values) {
          const { total } = await large.get(path, {
            ...selection,
            [`filter.${name}`]: value,
            limit: "1",
          });
          const found = filters[index]?.values?.find((each) => each.value === value)?.count ?? 0;
          expect(found, `${path} ${JSON.stringify(selection)}: ${name}=${value}`).toBe(total);
        }
      }),
    );
  }
});

it("gives a range of prices that contains each product, and not more", {
  timeout: 120_000,
}, async () => {
  for (let round = 0; round < 40; round++) {
    const { "filter.price.min": _min, "filter.price.max": _max, ...selection } = randomSelection();
    const { total, filters } = await large.get("search", { ...selection, count: "price" });
    const { min, max } = filters?.[0] ?? {};
    if (total === 0) {
      expect([min, max]).toEqual([undefined, undefined]);
      continue;
    }
    if (min === undefined || max === undefined) throw new Error("The range is absent");
    const totalWith = async (range: Parameters) =>
      (await large.get("search", { ...selection, ...range })).total;
    const context = JSON.stringify(selection);
    const all = { "filter.price.min": String(min), "filter.price.max": String(max) };
    expect(await totalWith(all), context).toBe(total);
    expect(await totalWith({ "filter.price.max": String(min) }), context).toBeGreaterThan(0);
    expect(await totalWith({ "filter.price.min": String(max) }), context).toBeGreaterThan(0);
    expect(await totalWith({ "filter.price.min": String(max + 0.01) }), context).toBe(0);
    expect(await totalWith({ "filter.price.max": String(min - 0.01) }), context).toBe(0);
  }
});

it("follows a change of a product", { timeout: 30_000 }, async () => {
  const { domain, shop, get } = small;
  const updatedAt = new Date();
  const products = shop.store.products.map((product) =>
    product.id === 4 ? { ...product, updatedAt, vendor: "Oakhurst" } : product,
  );
  shop.store = { ...shop.store, products };
  const payload = {
    id: 4,
    admin_graphql_api_id: gid("Product", 4),
    updated_at: updatedAt.toISOString(),
  };
  expect((await server.sendWebhook(domain, "products/update", payload)).status).toBe(200);
  await expect
    .poll(async () => (await get("search", { count: "vendor" })).filters, { timeout: 10_000 })
    .toMatchObject([{ values: [{}, {}, count("Oakhurst", 1)] }]);
});
