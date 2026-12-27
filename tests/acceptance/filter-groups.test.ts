// UMA-346: a merchant selects the filters of the storefront, and groups their values.
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct, type TestStore } from "./shopify-store.ts";

const market = gid("Market", 1);
const COLLECTION = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;
/** A change of the merchant must be visible in this time. */
const IN_TIME = { timeout: 10_000, interval: 200 };

/** The words of the public API. */
interface Group {
  value: string;
  labels?: Record<string, string>;
  values: string[];
}
type StoreFilter = { name: string; groups?: Group[] };
type Value = { value: string; label: string; count: number };
type CountedFilter = { filter: string; label?: string; values?: Value[]; min?: number };
type Results = { products: { id: string }[]; total: number; filters?: CountedFilter[] };
type Parameters = Record<string, string | string[]>;

const color = { name: "Color", translations: { fr: { name: "Couleur" } } };
const PRODUCTS: TestProduct[] = [
  {
    id: 1,
    title: "Linen shirt",
    vendor: "Marlow",
    tags: ["summer"],
    option: color,
    secondOption: "Size",
    // Two colors of one group. The product counts one time.
    variants: [
      { value: "Navy", second: "S", price: 20 },
      { value: "Sky", second: "M", price: 30, isSoldOut: true },
      { value: "Red", second: "L", price: 25 },
    ],
  },
  {
    id: 2,
    title: "Cotton shirt",
    vendor: "Northfell",
    tags: ["beach", "summer"],
    option: color,
    secondOption: "Size",
    variants: [
      { value: "Blue", second: "M", price: 40 },
      { value: "Red", second: "S", price: 40 },
    ],
  },
  {
    id: 3,
    title: "Wool scarf",
    vendor: "Marlow Ltd",
    option: color,
    variants: [{ value: "Sky", price: 15 }],
  },
  { id: 4, title: "Gift", variants: [{ value: "Default Title", price: 5 }] },
];
const BLUE: Group = { value: "Blue", labels: { fr: "Bleu" }, values: ["Navy", "Sky"] };

let database: TestDatabase;
let engine: TestEngine;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;
let other: Shop;
let requests = 0;

interface Shop {
  domain: string;
  publicKey: string;
  secretKey: string;
  search(path: string, parameters: Parameters): Promise<Response>;
  /** Gives the body of a correct answer. */
  get(path: string, parameters: Parameters): Promise<Results>;
  save(filters: unknown, key?: string, basedOn?: number): Promise<Response>;
  /** Sends a body as it is. */
  send(body: unknown): Promise<Response>;
  read(key?: string): Promise<Response>;
}

async function installShop(domain: string): Promise<Shop> {
  const store: TestStore = {
    locales: ["en", "fr"].map((locale) => ({ locale, published: true })),
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: PRODUCTS,
    collections: [{ id: 1, title: "Some", productIds: [1, 3] }],
  };
  shopify.addShop(domain, store);
  expect((await server.openApp(domain)).status).toBe(200);
  const makeKey = async (type: string) => {
    const body = JSON.stringify({ type, name: "Test" });
    const made = await server.asMerchant(domain, "/v1/keys", { method: "POST", body });
    return ((await made.json()) as { key: string }).key;
  };
  const [publicKey, secretKey] = [await makeKey("public"), await makeKey("secret")];
  const withKey = (key: string) => ({ authorization: `Bearer ${key}` });
  const search = (path: string, parameters: Parameters) => {
    const all = Object.entries({ key: publicKey, market, locale: "en", ...parameters });
    const pairs = all.flatMap(([name, values]) => [values].flat().map((value) => [name, value]));
    // Each request comes from a different shopper, because one shopper has a limit.
    const address = `10.0.${Math.floor(++requests / 250) % 250}.${requests % 250}`;
    return fetch(`${server.url}/v1/${path}?${new URLSearchParams(pairs)}`, {
      headers: { "x-forwarded-for": address },
    });
  };
  const send = (body: unknown, key = secretKey) =>
    fetch(`${server.url}/v1/filters`, {
      method: "PUT",
      headers: { ...withKey(key), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    domain,
    publicKey,
    secretKey,
    search,
    async get(path, parameters) {
      const response = await search(path, parameters);
      const answer = await response.text();
      expect(response.status, `${JSON.stringify(parameters)} ${answer}`).toBe(200);
      return JSON.parse(answer) as Results;
    },
    save: (filters, key = secretKey, basedOn) => send({ filters, basedOn }, key),
    send,
    read: (key = secretKey) => fetch(`${server.url}/v1/filters`, { headers: withKey(key) }),
  };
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
  shop = await installShop("groups.myshopify.com");
  other = await installShop("other.myshopify.com");
}, 300_000);
it("has an index of both stores", { timeout: 60_000 }, async () => {
  const totalOf = async (one: Shop, path: string) =>
    ((await (await one.search(path, {})).json()) as Partial<Results>).total;
  for (const one of [shop, other]) {
    await expect.poll(() => totalOf(one, "search"), { timeout: 30_000 }).toBe(4);
    await expect.poll(() => totalOf(one, COLLECTION), { timeout: 30_000 }).toBe(2);
  }
});

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

const count = (value: string, count: number, label = value): Value => ({ value, label, count });

/** Each answer of `/v1/filters` tells the version of the filters. */
const version = expect.any(Number);

/** Saves the filters, and waits until the storefront gets them. */
async function saveAndWait(filters: StoreFilter[]) {
  const saved = await shop.save(filters);
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toEqual({ filters, version });
  // The first filter always changes between two tests.
  const names = filters.map(({ name }) => `filter.${name}`);
  await expect
    .poll(async () => {
      const { filters: counted = [] } = await shop.get("search", { count: "store" });
      return counted.map(({ filter }) => filter);
    }, IN_TIME)
    .toEqual(names);
}

it("starts without filters, and keeps those that the merchant saves", async () => {
  expect(await (await shop.read()).json()).toEqual({ filters: [], version: 0 });
  expect((await shop.get("search", { count: "store" })).filters).toEqual([]);

  const filters: StoreFilter[] = [
    { name: "option.Color", groups: [BLUE] },
    { name: "price" },
    { name: "vendor", groups: [{ value: "Marlow", values: ["Marlow Ltd"] }] },
  ];
  await saveAndWait(filters);
  expect(await (await shop.read()).json()).toEqual({ filters, version });
  // A client can change the answer and send it back.
  const back = await shop.send(await (await shop.read()).json());
  expect(back.status).toBe(200);
  // The admin page has no key.
  const read = await server.asMerchant(shop.domain, "/v1/filters");
  expect(await read.json()).toEqual({ filters, version });
});

it("gives the filters in the order of the merchant, with correct groups", async () => {
  const { filters } = await shop.get("search", { count: "store" });
  expect(filters).toEqual([
    {
      filter: "filter.option.Color",
      label: "Color",
      // "Blue" also has the products with the value "Blue".
      values: [count("Blue", 3), count("Red", 2)],
    },
    { filter: "filter.price", min: 5, max: 40 },
    { filter: "filter.vendor", values: [count("Marlow", 2), count("Northfell", 1)] },
  ]);

  const inCollection = await shop.get(COLLECTION, { count: "store", locale: "fr" });
  expect(inCollection.filters).toMatchObject([
    { label: "Couleur", values: [count("Blue", 2, "Bleu"), count("Red", 1)] },
    { min: 15, max: 30 },
    { values: [count("Marlow", 2)] },
  ]);
});

it("also groups the values of a filter that the request names", async () => {
  const { filters } = await shop.get("search", { count: ["option.Size", "option.Color"] });
  expect(filters).toMatchObject([
    { values: [count("M", 2), count("S", 2), count("L", 1)] },
    { values: [count("Blue", 3), count("Red", 2)] },
  ]);
});

it("finds the products of a group, and the other filters are for the same variant", async () => {
  const ids = async (path: string, parameters: Parameters) => {
    const { products, total } = await shop.get(path, parameters);
    expect(total).toBe(products.length);
    return products.map(({ id }) => Number(id.split("/").pop())).toSorted();
  };
  const blue = { "filter.option.Color": "Blue" };
  expect(await ids("search", blue)).toEqual([1, 2, 3]);
  expect(await ids(COLLECTION, blue)).toEqual([1, 3]);
  expect(await ids("search", { ...blue, "filter.option.Size": "M" })).toEqual([1, 2]);
  expect(
    await ids("search", { ...blue, "filter.option.Size": "M", "filter.available": "true" }),
    "the M of product 1 is sold out",
  ).toEqual([2]);
  expect(await ids("search", { ...blue, "filter.price.max": "20" })).toEqual([1, 3]);
  expect(await ids("search", { "filter.option.Color": ["Blue", "Red"] })).toEqual([1, 2, 3]);
  expect(await ids("search", { "filter.vendor": "Marlow" })).toEqual([1, 3]);
  // An old address with one value of the group continues to operate.
  expect(await ids("search", { "filter.option.Color": "Navy" })).toEqual([1]);

  const { filters } = await shop.get("search", {
    ...blue,
    "filter.option.Size": "M",
    count: ["option.Color", "option.Size", "price"],
  });
  expect(filters).toMatchObject([
    { values: [count("Blue", 2)] },
    { values: [count("M", 2), count("S", 1)] },
    { min: 30, max: 40 },
  ]);
});

it("gives each count that the shopper gets after the selection", async () => {
  const selections: Parameters[] = [
    {},
    { "filter.option.Size": "S" },
    { "filter.available": "true" },
    { "filter.price.min": "20", "filter.price.max": "30" },
    { "filter.option.Size": ["S", "M"], "filter.available": "true", "filter.price.min": "25" },
    { "filter.vendor": "Marlow", q: "shirt" },
    { "filter.option.Color": "Blue", "filter.vendor": "Northfell" },
    { q: "shrit" },
  ];
  let compared = 0;
  for (const path of ["search", COLLECTION]) {
    for (const { q, ...selection } of selections) {
      if (q && path === COLLECTION) continue;
      const all = { ...selection, ...(q && { q }) };
      const { filters = [] } = await shop.get(path, { ...all, count: "store" });
      for (const { filter, values = [] } of filters) {
        for (const { value, count } of values) {
          const { total } = await shop.get(path, { ...all, [filter]: value });
          expect(count, `${path} ${JSON.stringify(all)}: ${filter}=${value}`).toBe(total);
          compared++;
        }
      }
    }
  }
  expect(compared).toBeGreaterThan(30);
});

it("follows a change of a group in 10 seconds, without a new index", async () => {
  const indexes = () => engine.request("GET", "/_cat/indices/primrow-*?h=index&s=index");
  const before = await indexes();
  await saveAndWait([
    { name: "tag", groups: [{ value: "Holiday", values: ["beach", "summer"] }] },
    { name: "option.Color", groups: [{ value: "Warm", values: ["Red"] }] },
  ]);
  const { filters } = await shop.get("search", { count: "store" });
  expect(filters).toMatchObject([
    { values: [count("Holiday", 2)] },
    { values: [count("Sky", 2), count("Warm", 2), count("Blue", 1), count("Navy", 1)] },
  ]);
  const holiday = await shop.get("search", { "filter.tag": "Holiday" });
  expect(holiday.total).toBe(2);
  expect(await indexes()).toBe(before);
});

it("keeps the filters of each store apart", async () => {
  expect(await (await other.read()).json()).toEqual({ filters: [], version: 0 });
  expect((await other.get("search", { count: "store" })).filters).toEqual([]);
  expect((await other.get("search", { "filter.option.Color": "Blue" })).total).toBe(1);
});

it("lets only a merchant or a secret key read and change the filters", async () => {
  const before = await (await shop.read()).json();
  for (const [key, status] of [
    [shop.publicKey, 403],
    ["sk_wrong", 401],
    ["", 401],
  ] as const) {
    expect((await shop.read(key)).status, key).toBe(status);
    expect((await shop.save([], key)).status, key).toBe(status);
  }
  expect(await (await shop.read()).json()).toEqual(before);
});

it("refuses filters that cannot operate, and keeps the old ones", async () => {
  const before = await (await shop.read()).json();
  const group = (changes: Partial<Group> = {}) => ({ ...BLUE, ...changes });
  const many = (length: number) => Array.from({ length }, (_, index) => `Name ${index}`);
  for (const filters of [
    undefined,
    "price",
    [{ name: "colour" }],
    [{ name: "option." }],
    [{ name: "store" }],
    [{ name: "price", groups: [group()] }],
    [{ name: "available", groups: [group()] }],
    [{ name: "number.custom.weight", groups: [group()] }],
    [{ name: "vendor" }, { name: "vendor" }],
    [{ name: "option.Color", groups: [group(), group({ values: ["Red"] })] }],
    [{ name: "option.Color", groups: [group({ value: "" })] }],
    [{ name: "option.Color", groups: [group({ values: [] })] }],
    [{ name: "option.Color", groups: [group({ values: [""] })] }],
    [{ name: "option.Color", groups: [group({ values: many(501) })] }],
    [{ name: "option.Color", groups: many(51).map((value) => group({ value })) }],
    [{ name: "option.Color", label: "Colour" }],
    many(26).map((name) => ({ name: `option.${name}` })),
  ]) {
    const response = await shop.save(filters);
    expect(response.status, JSON.stringify(filters)?.slice(0, 200)).toBe(400);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/./) });
  }
  expect((await shop.save([{ name: `option.${"x".repeat(2_000_000)}` }])).status).toBe(413);
  expect(await (await shop.read()).json()).toEqual(before);
});

it("keeps the change of a different person", async () => {
  const save = async (name: string, basedOn?: number) => {
    const response = await other.save([{ name }], undefined, basedOn);
    return [response.status, ((await response.json()) as { version?: number }).version];
  };
  expect(await save("vendor", 0)).toEqual([200, 1]);
  // A different person also started with no filters.
  expect((await save("tag", 0))[0]).toBe(409);
  expect(await save("price", 1)).toEqual([200, 2]);
  expect((await save("tag", 1))[0]).toBe(409);
  expect((await save("tag", 3))[0]).toBe(409);
  const filters = [{ name: "price" }];
  expect(await (await other.read()).json()).toEqual({ filters, version: 2 });
  // An old client can send an old answer back. It does not know the status 409.
  const back = await other.send({ filters, version: 0 });
  expect([back.status, await back.json()]).toEqual([200, { filters, version: 3 }]);
  // A server of the merchant can replace all filters at each time.
  expect(await save("type")).toEqual([200, 4]);
  for (const basedOn of [-1, 1.5, 2 ** 31]) expect((await save("tag", basedOn))[0]).toBe(400);
});

it("removes all filters", async () => {
  await saveAndWait([]);
  expect((await shop.get("search", { "filter.option.Color": "Blue" })).total).toBe(1);
});
