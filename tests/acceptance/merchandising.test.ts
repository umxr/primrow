// UMA-308: what a page needs so that a person can make rules: the collections, the products, and a
// preview of the draft.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct, type TestStore } from "./shopify-store.ts";

const VIEWER = "2";
const PRODUCTS: TestProduct[] = [
  { id: 1, title: "Linen shirt", tags: ["old"], images: 2, translations: { fr: { title: "Lin" } } },
  { id: 2, title: "Cotton shirt", tags: ["new"] },
  { id: 3, title: "Shirt", tags: ["sale"] },
  { id: 4, title: "Long wool shirt for winter", tags: ["new", "old"] },
  { id: 5, title: "Leather belt", tags: ["new"] },
  { id: 6, title: "Draft shirt", status: "DRAFT" },
].map((product) => ({
  ...(product as TestProduct),
  variants: [{ value: "One", price: product.id * 10 }],
}));
/** The orders without a rule. */
const SHIRTS = [3, 1, 2, 4];
const ALL = gid("Collection", 1);

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;
let other: Shop;

const store = (): TestStore => ({
  locales: ["en", "fr"].map((locale) => ({ locale, published: true })),
  markets: [
    { id: 1, countries: ["GB", "IE"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["US"], currency: "USD", rate: 1 },
  ],
  backupRegion: "US",
  definitions: [],
  products: PRODUCTS,
  collections: [
    { id: 1, title: "Summer", productIds: [5, 4, 3, 2, 1], translations: { fr: { title: "Été" } } },
    { id: 2, title: "autumn 100% wool", productIds: [4] },
    { id: 3, title: "Winter_sale", productIds: [] },
  ],
});

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "screens.myshopify.com", store());
  other = await installShop(server, shopify, "other.myshopify.com", {
    ...store(),
    products: PRODUCTS.slice(0, 1).map((product) => ({ ...product, id: 9 })),
    collections: [{ id: 9, title: "Summer of the other", productIds: [9] }],
  });
  // The places in the collections come into the index after the products.
  const totals = () =>
    Promise.all(
      ["search", `collections/${encodeURIComponent(ALL)}/products`].map(async (path) => {
        const response = await shop.search(path);
        return ((await response.json()) as { total?: number }).total;
      }),
    );
  await vi.waitFor(async () => expect(await totals()).toEqual([5, 5]), {
    timeout: 60_000,
    interval: 200,
  });

  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const people = await server.asMerchant(shop.domain, "/v1/people");
  const { people: all } = (await people.json()) as { people: { id: string; isYou: boolean }[] };
  const viewer = all.find(({ isYou }) => !isYou);
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  const change = await server.asMerchant(shop.domain, `/v1/people/${viewer?.id}`, init);
  expect(change.status).toBe(200);
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

/** As the page of the app, for a person who can only read. */
const ask = (path: string, parameters: Record<string, string | string[]> = {}) => {
  const pairs = Object.entries(parameters).flatMap(([name, values]) =>
    [values].flat().map((value) => [name, value]),
  );
  const query = new URLSearchParams(pairs);
  return server.asMerchant(shop.domain, `/v1/${path}?${query}`, {}, VIEWER);
};
async function read<T>(path: string, parameters?: Record<string, string | string[]>) {
  const response = await ask(path, parameters);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text) as T;
}

it("tells the language and the markets of the store, the main one first", async () => {
  expect(await read("store")).toEqual({
    locale: "en",
    isStopped: false,
    markets: [
      { id: gid("Market", 2), currency: "USD", countries: ["US"] },
      { id: gid("Market", 1), currency: "GBP", countries: ["GB", "IE"] },
    ],
  });
});

describe("the collections", () => {
  type Collections = {
    collections: { id: string; title: string; products: number }[];
    total: number;
  };
  const find = async (q: string) =>
    (await read<Collections>("collections", { q })).collections.map(({ title }) => title);

  it("gives the titles of some collections, without those that do not exist", async () => {
    const all = (await read<Collections>("collections")).collections;
    const ids = [all[2]?.id, "gid://shopify/Collection/999", all[0]?.id].map(String);
    const send = async (...id: string[]) => {
      const query = new URLSearchParams(id.map((one) => ["id", one]));
      return shop.send("GET", `collections?${query}`);
    };
    const { collections, total } = (await (await send(...ids)).json()) as Collections;
    expect([collections, total]).toEqual([[all[0], all[2]], 2]);
    const one = (await (await send(String(all[1]?.id))).json()) as Collections;
    expect(one.collections).toEqual([all[1]]);
    // The text and the IDs operate together.
    const titlesOf = async (q: string) => {
      const query = new URLSearchParams([...ids.map((id) => ["id", id]), ["q", q]]);
      const both = await (await shop.send("GET", `collections?${query}`)).json();
      return (both as Collections).collections.map(({ title }) => title);
    };
    expect(await titlesOf("aut")).toEqual(["autumn 100% wool"]);
    expect(await titlesOf("sum")).toEqual([]);
    expect((await send("")).status).toBe(400);
    expect((await send(...Array.from({ length: 101 }, (_, id) => `${id}`))).status).toBe(400);
  });

  it("come by title, with the number of their products", async () => {
    expect(await read<Collections>("collections")).toEqual({
      collections: [
        { id: gid("Collection", 2), title: "autumn 100% wool", products: 1 },
        { id: ALL, title: "Summer", products: 5 },
        { id: gid("Collection", 3), title: "Winter_sale", products: 0 },
      ],
      total: 3,
      page: 1,
    });
  });

  it("have pages", async () => {
    const { collections, total } = await read<Collections>("collections", {
      limit: "2",
      page: "2",
    });
    expect([collections.map(({ title }) => title), total]).toEqual([["Winter_sale"], 3]);
  });

  it("have a search in the title, and a sign is only a sign", async () => {
    expect(await find("SUM")).toEqual(["Summer"]);
    expect(await find("m")).toEqual(["autumn 100% wool", "Summer"]);
    expect(await find("%")).toEqual(["autumn 100% wool"]);
    expect(await find("_")).toEqual(["Winter_sale"]);
    expect(await find("\\")).toEqual([]);
  });
});

describe("the products", () => {
  type Named = { products: { id: string; title: string; image?: { url: string } }[] };
  const titlesOf = async (...ids: string[]) =>
    (await read<Named>("products", { id: ids })).products.map(({ title }) => title);

  it("come by their ID in the same order, also when no shopper can see them", async () => {
    const ids = [6, 1, 777].map((id) => gid("Product", id));
    const { products } = await read<Named>("products", { id: ids });
    expect(products).toEqual([
      { id: ids[0], title: "Draft shirt", isPublished: false },
      {
        id: ids[1],
        title: "Linen shirt",
        isPublished: true,
        image: { url: expect.stringContaining("http") },
      },
    ]);
  });

  it("are only those of the store", async () => {
    expect(await titlesOf(gid("Product", 9))).toEqual([]);
  });

  it("can be 100 in one request", async () => {
    const ids = Array.from({ length: 101 }, (_, index) => gid("Product", index + 1));
    expect(await titlesOf(...ids.slice(0, 100))).toHaveLength(6);
    expect((await ask("products", { id: ids })).status).toBe(400);
    expect((await ask("products")).status).toBe(400);
  });
});

describe("the preview", () => {
  type Preview = { products: { id: string; title: string; rule?: string }[]; total: number };
  const place = { market: gid("Market", 1), locale: "en" };
  const product = (id: number) => gid("Product", id);
  const tag = (value: string) => ({ filter: "tag", values: [value] });
  const save = async (rules: object[]) =>
    expect((await shop.send("PUT", "rules/draft", { rules })).status).toBe(200);
  const marksOf = ({ products }: Preview) =>
    products.map(({ id, rule }) => [Number(id.split("/").pop()), rule]);
  const search = async (parameters = {}) =>
    marksOf(await read<Preview>("preview/search", { q: "shirt", ...place, ...parameters }));

  it("shows the draft and the action of each product", async () => {
    await save([
      {
        queries: ["shirt"],
        pin: [product(2)],
        boost: [tag("new"), { products: [product(1)] }],
        bury: [tag("old")],
      },
    ]);
    // The pin of 2 is stronger than its boost, and the bury of 1 and 4 is stronger than their boost.
    expect(await search()).toEqual([
      [2, "pin"],
      [3, undefined],
      [1, "bury"],
      [4, "bury"],
    ]);
    const shoppers = (await (await shop.search("search", { q: "shirt" })).json()) as Preview;
    expect(marksOf(shoppers)).toEqual(SHIRTS.map((id) => [id, undefined]));
  });

  it("shows the action also with an order by price, with filters and on a second page", async () => {
    await save([{ queries: ["shirt"], boost: [tag("new")], hide: [{ products: [product(3)] }] }]);
    expect(await search({ sort: "price_asc" })).toEqual([
      [1, undefined],
      [2, "boost"],
      [4, "boost"],
    ]);
    expect(await search({ "filter.tag": "old" })).toEqual([
      [4, "boost"],
      [1, undefined],
    ]);
    expect(await search({ limit: "1", page: "2" })).toEqual([[4, "boost"]]);
  });

  it("shows a collection", async () => {
    await save([{ collections: [ALL], pin: [product(1)], bury: [{ products: [product(5)] }] }]);
    const path = `preview/collections/${encodeURIComponent(ALL)}/products`;
    expect(marksOf(await read<Preview>(path, place))).toEqual([
      [1, "pin"],
      [4, undefined],
      [3, undefined],
      [2, undefined],
      [5, "bury"],
    ]);
  });

  it("tells which rules of the draft operate in the list", async () => {
    const rules = [
      { queries: ["belt"], boost: [tag("new")] },
      { queries: ["Shirts", "belt"], boost: [tag("new")] },
      { collections: [ALL], bury: [tag("old")] },
      { queries: ["shirt"], pin: [product(2)] },
    ];
    await save(rules);
    const draftOf = async (path: string, q?: string) =>
      (await read<{ draft: object }>(path, { ...place, ...(q && { q }) })).draft;
    const { version } = (await (await shop.send("GET", "rules/draft")).json()) as {
      version: number;
    };
    // The server decides that "shirt" and "Shirts" are one text, so a screen does not need to know.
    expect(await draftOf("preview/search", "shirt")).toEqual({
      version,
      rules: [1, 3],
      otherTimes: [],
    });
    expect(await draftOf("preview/search")).toEqual({ version, rules: [], otherTimes: [] });
    const path = `preview/collections/${encodeURIComponent(ALL)}/products`;
    expect(await draftOf(path)).toEqual({ version, rules: [2], otherTimes: [] });
    const shoppers = await (await shop.search("search", { q: "shirt", rules: "draft" })).json();
    expect(shoppers).not.toHaveProperty("draft");
  });

  it("shows the values for a rule, and not the groups of the filters", async () => {
    const groups = [{ value: "All", values: ["new", "old"] }];
    const draft = { rules: [], filters: [{ name: "tag", groups }] };
    const saved = await shop.send("PUT", "rules/draft", draft);
    expect(saved.status).toBe(200);
    const { version } = (await saved.json()) as { version: number };
    expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
    const { filters } = await read<{ filters: unknown[] }>("preview/search", {
      ...place,
      count: "tag",
    });
    expect(filters).toEqual([
      {
        filter: "filter.tag",
        values: [
          { value: "new", label: "new", count: 3 },
          { value: "old", label: "old", count: 2 },
          { value: "sale", label: "sale", count: 1 },
        ],
      },
    ]);
    // A shopper can select the group, and the preview shows what the shopper gets.
    const collection = `collections/${encodeURIComponent(ALL)}/products`;
    for (const path of ["search", collection]) {
      const parameters = { ...place, "filter.tag": "All" };
      // The server reads the published version again after some seconds.
      const total = async () => (await shop.get(path, parameters)).total;
      await expect.poll(total, { timeout: 15_000 }).toBeGreaterThan(0);
      const expected = { total: await total() };
      expect(await read(`preview/${path}`, parameters), path).toMatchObject(expected);
    }
  });
});

// UMA-351: a person can try a rule, and no other person sees it.
describe("a preview of rules that nobody saved", () => {
  type Preview = {
    products: { id: string; rule?: string }[];
    total: number;
    draft: object;
    redirect?: string;
  };
  const product = (id: number) => gid("Product", id);
  const place = { market: gid("Market", 1), locale: "en" };
  const pathFor = (parameters: Record<string, string>) =>
    `preview/search?${new URLSearchParams({ ...place, ...parameters })}`;
  const send = (body: unknown, parameters: Record<string, string> = {}, key?: string) =>
    shop.send("POST", pathFor({ q: "shirt", ...parameters }), body, key);
  async function preview(body: object, parameters?: Record<string, string>): Promise<Preview> {
    const answer = await send(body, parameters);
    expect(answer.status, await answer.clone().text()).toBe(200);
    return (await answer.json()) as Preview;
  }
  const marksOf = ({ products }: Preview) =>
    products.map(({ id, rule }) => [Number(id.split("/").pop()), rule]);
  const pin = (id: number) => ({ rules: [{ queries: ["shirt"], pin: [product(id)] }] });
  const readDraft = async () => (await shop.send("GET", "rules/draft")).json();

  beforeAll(async () => {
    const rules = [{ queries: ["shirt"], hide: [{ products: [product(1)] }] }];
    expect((await shop.send("PUT", "rules/draft", { rules })).status).toBe(200);
  });

  it("uses only the rules of the request, and saves nothing", async () => {
    const before = await readDraft();
    const rules = [
      { queries: ["belt"], pin: [product(5)] },
      { queries: ["Shirts"], pin: [product(4)], bury: [{ products: [product(3)] }] },
    ];
    const answer = await preview({ rules });
    expect(marksOf(answer)).toEqual([
      [4, "pin"],
      [1, undefined],
      [2, undefined],
      [3, "bury"],
    ]);
    expect(answer.draft).toEqual({ version: 0, rules: [1], otherTimes: [] });

    expect(await readDraft()).toEqual(before);
    const saved = (await read<Preview>("preview/search", { q: "shirt", ...place })) as Preview;
    expect(marksOf(saved).map(([id]) => id)).toEqual([3, 2, 4]);
    const shoppers = (await (await shop.search("search", { q: "shirt" })).json()) as Preview;
    expect(marksOf(shoppers).map(([id]) => id)).toEqual(SHIRTS);
  });

  it("gives each person the own rules at the same time", async () => {
    const ids = Array.from({ length: 24 }, (_, index) => (index % 4) + 1);
    const answers = await Promise.all(ids.map((id) => preview(pin(id))));
    expect(answers.map((answer) => marksOf(answer)[0])).toEqual(ids.map((id) => [id, "pin"]));
  });

  it("has the filters, the order, the pages and the time of the other preview", async () => {
    const { rules } = pin(4);
    const first = async (parameters: Record<string, string>) =>
      marksOf(await preview({ rules }, parameters));
    expect(await first({ "filter.tag": "old" })).toEqual([
      [4, "pin"],
      [1, undefined],
    ]);
    expect(await first({ sort: "price_asc", limit: "1" })).toEqual([[1, undefined]]);
    expect(await first({ limit: "1", page: "2" })).toEqual([[3, undefined]]);
    const later = [{ ...rules[0], startsAt: "2090-01-01T00:00:00Z" }];
    expect(await preview({ rules: later })).toMatchObject({
      draft: { rules: [], otherTimes: [0] },
    });
    const at = "2090-01-02T00:00:00Z";
    expect(await preview({ rules: later }, { at })).toMatchObject({ draft: { rules: [0] } });
  });

  it("also uses the synonyms and the redirects of the request", async () => {
    const synonyms = [{ words: ["belt", "shirt"] }];
    const redirects = [{ queries: ["belt"], url: "/pages/belts" }];
    const answer = await preview({ rules: [], synonyms, redirects }, { q: "belt" });
    expect(answer).toMatchObject({ total: 5, redirect: "/pages/belts" });
    expect(await preview({ rules: [] }, { q: "belt" })).toMatchObject({ total: 1 });
  });

  it("accepts a body of 200,000 bytes, and refuses one more byte", async () => {
    const statusFor = async (bytes: number) => {
      // Spaces after the rules change only the size.
      const body = JSON.stringify(pin(1)).padEnd(bytes);
      const headers = {
        authorization: `Bearer ${shop.secretKey}`,
        "content-type": "application/json",
      };
      const url = `${server.url}/v1/${pathFor({ q: "shirt" })}`;
      return (await fetch(url, { method: "POST", headers, body })).status;
    };
    expect(await statusFor(200_000)).toBe(200);
    expect(await statusFor(200_001)).toBe(413);
  });

  it("refuses wrong rules, a public key and a page of a different site", async () => {
    const wrong = [
      undefined,
      {},
      { rules: [{ queries: ["shirt"] }] },
      { rules: [{ queries: ["shirt"], pin: [product(1)], text: "Hello" }] },
      { ...pin(1), basedOn: 1 },
    ];
    for (const body of wrong) {
      expect((await send(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await send(pin(1), { page: "0" })).status).toBe(400);
    expect((await send(pin(1), {}, shop.publicKey)).status).toBe(403);
    expect((await send(pin(1), {}, "sk_wrong")).status).toBe(401);
    const answer = await server.asMerchant(shop.domain, `/v1/${pathFor({ q: "shirt" })}`, {
      method: "OPTIONS",
    });
    expect(answer.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("the access", () => {
  const PATHS = [
    "store",
    "collections",
    `products?id=${encodeURIComponent(gid("Product", 1))}`,
    `preview/search?q=shirt&locale=en&market=${encodeURIComponent(gid("Market", 1))}`,
    `preview/collections/${encodeURIComponent(ALL)}/products?locale=en&market=${encodeURIComponent(gid("Market", 1))}`,
  ];

  it.each(PATHS)(
    "is for people and secret keys only, and not for a different site: %s",
    async (path) => {
      const statusWith = async (key: string) =>
        (await shop.send("GET", path, undefined, key)).status;
      expect(await statusWith(shop.secretKey)).toBe(200);
      expect(await statusWith(shop.publicKey)).toBe(403);
      expect(await statusWith("sk_wrong")).toBe(401);
      const answer = await server.asMerchant(shop.domain, `/v1/${path}`, {
        headers: { origin: "https://evil.example.com" },
      });
      expect(answer.status).toBe(200);
      expect(answer.headers.get("access-control-allow-origin")).toBeNull();
    },
  );

  it("is only for the own store", async () => {
    const answer = await shop.send("GET", "collections", undefined, other.secretKey);
    expect(((await answer.json()) as { total: number }).total).toBe(1);
  });
});
