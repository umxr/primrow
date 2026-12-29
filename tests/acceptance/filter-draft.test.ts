// The filters of the storefront are a part of the draft, with the rules.
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

/** Shoppers get a change in less than 10 seconds. */
const IN_TIME = { timeout: 15_000, interval: 200 };
const COLOR = "option.Color";
const BLUE = { value: "Blue", values: ["Navy", "Sky"] };
const RED = { value: "Warm", values: ["Red"] };
const COLLECTION = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;
const RULES = [{ queries: ["shirt"], pin: [gid("Product", 3)] }];
const SYNONYMS = [{ words: ["tee", "shirt"] }];
const REDIRECTS = [{ queries: ["help"], url: "/pages/help" }];

interface Draft {
  version: number;
  published: boolean;
  rules: object[];
  filters?: object[];
}

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shops = 0;
let shop: Shop;

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});
beforeEach(async () => {
  const colors = ["Navy", "Sky", "Red"];
  shop = await installShop(server, shopify, `draft-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: colors.map((value, index) => ({
      id: index + 1,
      title: "Shirt",
      vendor: "Marlow",
      option: { name: "Color" },
      variants: [{ value, price: 10 }],
    })),
    collections: [{ id: 1, title: "Summer", productIds: [1, 2, 3] }],
  });
  const total = async () => (await shop.get(COLLECTION)).total;
  await vi.waitFor(async () => expect(await total()).toBe(3), IN_TIME);
});

/** Sends a request that must succeed. */
async function ask<T>(method: string, path: string, body?: object) {
  const response = await shop.send(method, path, body);
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as T;
}
const save = (content: object) => ask<Draft>("PUT", "rules/draft", content);
const draft = () => ask<Draft>("GET", "rules/draft");
async function publish(content: object) {
  const { version } = await save(content);
  await ask("POST", "rules/publish", { version });
  return version;
}
/** The names of the filters in an answer, each one with its values. */
const filtersIn = ({ filters = [] }: Results) =>
  filters.map(({ filter, values = [] }) => [
    filter.replace("filter.", ""),
    ...values.map(({ value }) => value).toSorted(),
  ]);
const forShoppers = async (path = "search", parameters: Parameters = {}) =>
  filtersIn(await shop.get(path, { count: "store", ...parameters }));
const PLACE = { market: gid("Market", 1), locale: "en" };
const previewPath = (parameters: Record<string, string>, path = "search") =>
  `preview/${path}?${new URLSearchParams({ ...PLACE, ...parameters })}`;
/** What a person sees before the publication. */
const inPreview = async (path = "search") =>
  filtersIn(await ask<Results>("GET", previewPath({ count: "store" }, path)));

const ALL = [COLOR, "Navy", "Red", "Sky"];

it("shows a change of the filters in the preview, and shoppers get it with the publication", async () => {
  await publish({ rules: [], filters: [{ name: COLOR }] });
  await expect.poll(() => forShoppers(), IN_TIME).toEqual([ALL]);

  const filters = [{ name: "vendor" }, { name: COLOR, groups: [BLUE] }];
  const next = [
    ["vendor", "Marlow"],
    [COLOR, "Blue", "Red"],
  ];
  const { version } = await save({ rules: RULES, filters });
  const group = { "filter.option.Color": "Blue" };
  for (const path of ["search", COLLECTION]) {
    expect(await inPreview(path), path).toEqual(next);
    const selected = await ask<Results>("GET", previewPath(group, path));
    expect(selected.total, `the group in the preview of ${path}`).toBe(2);
    // The server of a merchant sees the draft in the search of the shoppers.
    const all = { ...group, count: "store", rules: "draft" };
    const answer = await shop.get(path, all, shop.secretKey);
    expect([answer.total, filtersIn(answer)], path).toEqual([2, next]);
  }
  // The time in which a server could give the draft to the shoppers.
  await sleep(6000);
  for (const path of ["search", COLLECTION]) {
    expect(await forShoppers(path), `the shoppers of ${path}`).toEqual([ALL]);
    expect((await shop.get(path, group)).total).toBe(0);
  }

  await ask("POST", "rules/publish", { version });
  await expect.poll(() => forShoppers(), IN_TIME).toEqual(next);
  // One publication gives all parts together.
  const search = await shop.get("search", { q: "shirt", ...group });
  expect(search.total).toBe(2);
  expect((await shop.get("search", { q: "shirt" })).products[0]?.id).toBe(gid("Product", 3));
  expect((await shop.get(COLLECTION, group)).total).toBe(2);
});

it("keeps the filters when a program sends only rules, and an empty list removes them", async () => {
  const filters = [{ name: COLOR, groups: [BLUE] }];
  await publish({ rules: [], filters });
  // The filters come from a published version, and then from a draft.
  for (const rules of [RULES, []]) {
    expect(await save({ rules, synonyms: SYNONYMS })).toMatchObject({ rules, filters });
    expect(await draft()).toMatchObject({ rules, filters, published: false });
  }
  await publish({ rules: RULES });
  const first = async () => (await shop.get("search", { q: "shirt" })).products[0]?.id;
  await expect.poll(first, IN_TIME).toBe(gid("Product", 3));
  expect(await forShoppers()).toEqual([[COLOR, "Blue", "Red"]]);

  await publish({ rules: RULES, filters: [] });
  await expect.poll(() => forShoppers(), IN_TIME).toEqual([]);
  expect((await draft()).filters).toEqual([]);
  // The other parts of the draft go away without their name, as before.
  expect(await save({ rules: [] })).toEqual({
    version: expect.any(Number),
    published: false,
    rules: [],
    filters: [],
  });
});

it("brings the old filters back with an old version", async () => {
  const old = await publish({
    rules: RULES,
    synonyms: SYNONYMS,
    redirects: REDIRECTS,
    filters: [{ name: COLOR, groups: [BLUE] }],
  });
  await publish({ rules: [], filters: [{ name: "vendor" }] });
  await expect.poll(() => forShoppers(), IN_TIME).toEqual([["vendor", "Marlow"]]);
  const kept = await ask<Draft>("GET", `rules/versions/${old}`);
  expect(kept.filters).toEqual([{ name: COLOR, groups: [BLUE] }]);

  await ask("POST", `rules/versions/${old}/restore`, {});
  await expect.poll(() => forShoppers(), IN_TIME).toEqual([[COLOR, "Blue", "Red"]]);
  expect(await draft()).toMatchObject({
    published: true,
    rules: RULES,
    filters: [{ name: COLOR, groups: [BLUE] }],
  });
});

it("tries filters that nobody saved, and else uses those of the draft", async () => {
  await publish({ rules: [], filters: [{ name: "vendor" }] });
  await save({ rules: [], filters: [{ name: COLOR, groups: [BLUE] }] });
  const preview = async (body: object) =>
    filtersIn(await ask<Results>("POST", previewPath({ count: "store" }), body));
  expect(await preview({ rules: [] })).toEqual([[COLOR, "Blue", "Red"]]);
  const groups = [RED];
  expect(await preview({ rules: [], filters: [{ name: COLOR, groups }] })).toEqual([
    [COLOR, "Navy", "Sky", "Warm"],
  ]);
  expect(await preview({ rules: [], filters: [] })).toEqual([]);
  expect((await draft()).filters).toEqual([{ name: COLOR, groups: [BLUE] }]);
});

it("gives exact values for a filter that the request of a preview names", async () => {
  await save({ rules: [], filters: [{ name: COLOR, groups: [BLUE] }] });
  // A rule selects exact values, so the page must show them.
  const answer = await ask<Results>("GET", previewPath({ count: COLOR }));
  expect(filtersIn(answer)).toEqual([ALL]);
});

it("accepts the largest rules and the largest filters together", async () => {
  const statusOf = async (body: string) => {
    const response = await fetch(`${server.url}/v1/rules/draft`, {
      method: "PUT",
      headers: { authorization: `Bearer ${shop.secretKey}`, "content-type": "application/json" },
      body,
    });
    const { error } = (await response.json()) as { error?: string };
    return [response.status, error];
  };
  const values = Array.from({ length: 500 }, (_, index) => String(index).padStart(396, "x"));
  const filters = [{ name: COLOR, groups: [{ value: "Blue", values }] }];
  const rules = Array.from({ length: 1000 }, (_, index) => ({
    name: "n".repeat(200),
    queries: [`text ${index} longer`],
    pin: Array.from({ length: 25 }, (_, id) => gid("Product", 10_000 + id)),
  }));
  // Both parts have exactly their limits.
  const missing = (limit: number, part: object) => limit - JSON.stringify(part).length;
  values[0] += "x".repeat(missing(200_000, filters));
  for (const rule of rules.slice(0, 1)) {
    rule.queries = [`text 0 longer${"x".repeat(missing(1_000_000, { rules }))}`];
  }
  const sizes = [filters, { rules }].map((part) => JSON.stringify(part).length);
  expect(sizes).toEqual([200_000, 1_000_000]);

  expect(await statusOf(JSON.stringify({ rules: [], filters }))).toEqual([200, undefined]);
  expect(await statusOf(JSON.stringify({ rules }))).toEqual([200, undefined]);
  // The page sends back all that it reads, so each draft must fit.
  const { version, published: _, ...read } = await draft();
  expect(read).toEqual({ rules, filters });
  expect(await statusOf(JSON.stringify({ ...read, basedOn: version }))).toEqual([200, undefined]);

  // A program can write spaces into the filters. The rules do not become larger with them.
  const spaces = " ".repeat(150_000);
  const formatted = JSON.stringify({ rules, filters: [] }).replace(/\[\]}$/, `[${spaces}]}`);
  expect(formatted.length).toBeGreaterThan(1_100_000);
  expect(await statusOf(formatted)).toEqual([200, undefined]);
  expect((await statusOf(JSON.stringify({ rules, filters })))[0]).toBe(200);

  // Without this limit, the server would keep the filters, and the page could not send all of it.
  const tooLarge = JSON.stringify({ rules }).padEnd(1_000_001);
  expect((await statusOf(tooLarge))[0], "only rules").toBe(413);
  const labels = Object.fromEntries(
    Array.from({ length: 300 }, (_, i) => [`x-${i}`, "y".repeat(900)]),
  );
  const largeFilters = [{ name: COLOR, groups: [{ ...BLUE, labels }] }];
  const refused = await statusOf(JSON.stringify({ rules: [], filters: largeFilters }));
  expect(refused).toEqual([400, expect.stringMatching(/^filters: .*200 kB/)]);
  // Each of these characters has three bytes.
  const chinese = values.map((_, index) => String(index).padStart(140, "蓝"));
  const inBytes = [{ name: COLOR, groups: [{ value: "Blue", values: chinese }] }];
  expect(JSON.stringify(inBytes).length).toBeLessThan(100_000);
  expect(await statusOf(JSON.stringify({ rules: [], filters: inBytes }))).toEqual(refused);
  expect((await draft()).filters).toEqual(filters);
});

it("refuses filters with a very large number of levels, and keeps the draft", async () => {
  const before = await draft();
  const levels = 90_000;
  const lists = `${"[".repeat(levels)}${"]".repeat(levels)}`;
  const objects = `${'{"a":'.repeat(levels)}1${"}".repeat(levels)}`;
  for (const [name, filters] of Object.entries({ lists, objects: `[${objects}]` })) {
    const response = await fetch(`${server.url}/v1/rules/draft`, {
      method: "PUT",
      headers: { authorization: `Bearer ${shop.secretKey}`, "content-type": "application/json" },
      body: `{"rules":[],"filters":${filters}}`,
    });
    const answer = await response.json();
    expect([response.status, answer], name).toEqual([
      400,
      { error: expect.stringMatching(/^filters: /) },
    ]);
  }
  expect(await draft()).toEqual(before);
});

it("has one way to save the filters", async () => {
  expect((await shop.send("GET", "filters")).status).toBe(404);
  expect((await shop.send("PUT", "filters", { filters: [] })).status).toBe(404);
  expect((await shop.send("GET", "filters/available")).status).toBe(200);
  const { paths } = (await (await fetch(`${server.url}/openapi.json`)).json()) as {
    paths: Record<string, Record<string, { description?: string }>>;
  };
  expect(paths["/v1/filters"]).toBeUndefined();
  expect(paths["/v1/rules/draft"]?.put?.description).toMatch(/without `filters`.*stay/i);
});
