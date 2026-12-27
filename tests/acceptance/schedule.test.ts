// UMA-309: a rule has a start and an end, and shoppers get it only between these times.
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const IN_TIME = { timeout: 15_000, interval: 200 };
const ALL = gid("Collection", 1);
const LIST = `collections/${encodeURIComponent(ALL)}/products`;
const product = (id: number) => gid("Product", id);
const SHIRT = { queries: ["shirt"], collections: [ALL] };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
  shop = await installShop(server, shopify, "schedule.myshopify.com", {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: "Shirt" })),
    collections: [{ id: 1, title: "All", productIds: [1, 2, 3] }],
  });
  // The places in the collections come into the index after the products.
  await vi.waitFor(async () => expect((await shop.get(LIST)).total).toBe(3), IN_TIME);
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

const save = (...rules: object[]) => shop.send("PUT", "rules/draft", { rules });
async function publish(...rules: object[]) {
  const saved = await save(...rules);
  expect(saved.status).toBe(200);
  const { version } = (await saved.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  return version;
}
const firstOf = async (path: string, query?: Record<string, string>) =>
  (await shop.get(path, query)).products[0]?.id;
interface Preview {
  products: { id: string; rule?: string }[];
  draft: { version: number; rules: number[]; otherTimes: number[] };
}
async function preview(path: string, query: Record<string, string>) {
  const all = new URLSearchParams({ locale: "en", country: "GB", ...query });
  const response = await shop.send("GET", `preview/${path}?${all}`);
  const body = (await response.json()) as Preview & { error?: string };
  const [first] = body.products ?? [];
  const { rules, otherTimes } = body.draft ?? {};
  return { status: response.status, first, rules, otherTimes, error: body.error };
}

it("gives a rule to the shoppers from its start until its end, without a request of the merchant", async () => {
  // The caches of the server need some seconds to get the published version.
  const start = Date.now() + 12_000;
  const end = start + 3000;
  await publish(
    {
      ...SHIRT,
      startsAt: new Date(start).toISOString(),
      endsAt: new Date(end).toISOString(),
      pin: [product(3)],
    },
    { ...SHIRT, pin: [product(2)] },
  );
  const lists: [string, Record<string, string>][] = [
    ["search", { q: "shirt" }],
    ["autocomplete", { q: "shirt" }],
    [LIST, {}],
  ];
  await vi.waitFor(async () => {
    for (const [path, query] of lists) expect(await firstOf(path, query)).toBe(product(2));
  }, IN_TIME);

  const seen = { before: 0, during: 0, after: 0 };
  while (Date.now() < end + 3000) {
    for (const [path, query] of lists) {
      const sent = Date.now();
      const first = await firstOf(path, query);
      const received = Date.now();
      // An answer on the exact time can be either of the two.
      if (received < start) seen.before++;
      else if (sent >= start && received < end) seen.during++;
      else if (sent >= end) seen.after++;
      else continue;
      const isInTime = sent >= start && received < end;
      expect(first, `${path} at ${sent - start} ms`).toBe(product(isInTime ? 3 : 2));
    }
  }
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(5);
}, 60_000);

it("shows in the preview what shoppers get at a different time", async () => {
  await publish(
    { ...SHIRT, startsAt: fromNow(DAY), endsAt: fromNow(2 * DAY), pin: [product(3)] },
    { ...SHIRT, endsAt: fromNow(DAY), pin: [product(1)] },
    { ...SHIRT, startsAt: fromNow(2 * DAY), pin: [product(2)] },
  );
  for (const [path, query] of [["search", { q: "shirt" }] as const, [LIST, {}] as const]) {
    const at = (ms: number) => preview(path, { ...query, at: fromNow(ms) });
    const pinned = (id: number) => ({ id: product(id), rule: "pin" });
    expect(await preview(path, query)).toMatchObject({ first: pinned(1), rules: [1] });
    expect(await at(12 * HOUR)).toMatchObject({ first: pinned(1), rules: [1] });
    expect(await at(36 * HOUR)).toMatchObject({ first: pinned(3), rules: [0] });
    expect(await at(72 * HOUR)).toMatchObject({ first: pinned(2), rules: [2] });
  }
  const wrong = await preview("search", { q: "shirt", at: "tomorrow" });
  expect(wrong).toMatchObject({ status: 400, error: expect.stringContaining("at: ") });
  // Shoppers cannot look at the plans of the merchant, also when the plans are published.
  await vi.waitFor(
    async () => expect(await firstOf("search", { q: "shirt" })).toBe(product(1)),
    IN_TIME,
  );
  const at = fromNow(36 * HOUR);
  expect(await firstOf("search", { q: "shirt", at })).toBe(product(1));
  expect(await firstOf(LIST, { at })).toBe(product(1));
});

it("tells in the preview which rules of the list operate only at a different time", async () => {
  await save(
    { ...SHIRT, startsAt: fromNow(DAY), pin: [product(3)] },
    { queries: ["hat"], startsAt: fromNow(DAY), pin: [product(3)] },
    { ...SHIRT, pin: [product(2)] },
    { ...SHIRT, endsAt: fromNow(-DAY), pin: [product(1)] },
  );
  for (const [path, query] of [["search", { q: "Shirts" }] as const, [LIST, {}] as const]) {
    expect(await preview(path, query)).toMatchObject({ rules: [2], otherTimes: [0, 3] });
    const tomorrow = await preview(path, { ...query, at: fromNow(2 * DAY) });
    expect(tomorrow).toMatchObject({ rules: [0, 2], otherTimes: [3] });
  }
  expect(await preview("search", {})).toMatchObject({ rules: [], otherTimes: [] });
});

it("starts at the exact time and ends before it", async () => {
  const [start, end] = ["2030-05-01T10:00:00+02:00", "2030-05-02T08:00:00Z"];
  const saved = await save({ ...SHIRT, startsAt: start, endsAt: end, pin: [product(3)] });
  // The merchant gets the times back as they wrote them.
  expect(await saved.json()).toMatchObject({ rules: [{ startsAt: start, endsAt: end }] });
  const rulesAt = async (at: string) => (await preview("search", { q: "shirt", at })).rules;
  expect(await rulesAt("2030-05-01T07:59:59.999Z")).toEqual([]);
  expect(await rulesAt("2030-05-01T08:00:00Z")).toEqual([0]);
  expect(await rulesAt("2030-05-02T07:59:59.999Z")).toEqual([0]);
  expect(await rulesAt("2030-05-02T08:00:00Z")).toEqual([]);
});

it("refuses times that cannot operate, and tells the reason", async () => {
  const refused = async (times: object) => {
    const response = await save({ ...SHIRT, ...times, pin: [product(1)] });
    expect(response.status).toBe(400);
    return ((await response.json()) as { error: string }).error;
  };
  const time = "2030-05-01T10:00:00Z";
  expect(await refused({ startsAt: time, endsAt: time })).toContain("after its start");
  // The two texts are in the opposite order of the two times.
  const [ten, nine] = ["2030-05-01T10:00:00Z", "2030-05-01T11:00:00+02:00"];
  expect(await refused({ startsAt: ten, endsAt: nine })).toContain("after its start");
  // Without a time zone, two persons can read two different times.
  for (const wrong of ["2030-05-01", "2030-05-01T10:00:00", "2030-02-30T10:00:00Z", 1, null]) {
    expect(await refused({ startsAt: wrong })).toContain("startsAt");
  }
  const leap = await refused({ startsAt: "2016-12-31T23:59:60Z", endsAt: time });
  expect(leap).toContain("with a time zone");
  expect(leap).not.toContain("after its start");
  await refused({ startsAt: `2030-05-01T10:00:00.${"0".repeat(500)}Z` });
  // A plan of the last year can stay in the draft.
  expect((await save({ ...SHIRT, endsAt: "2020-01-01T00:00:00Z", pin: [product(1)] })).status).toBe(
    200,
  );
});

it("limits only the rules that operate in a list at the same time", async () => {
  const pin = [product(1)];
  const usual = { ...SHIRT, pin };
  // Each plan starts at the time when the one before it ends.
  const days = Array.from({ length: 21 }, (_, day) => fromNow(day * DAY));
  const plans = days
    .slice(1)
    .map((endsAt, day) => ({ ...SHIRT, startsAt: days[day], endsAt, pin }));
  expect((await save(usual, usual, usual, usual, ...plans)).status).toBe(200);
  const refused = await save(usual, usual, usual, usual, usual, ...plans);
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toContain("5 rules at the same time");
});
