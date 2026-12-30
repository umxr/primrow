// UMA-324: a rule operates only for the shoppers of the markets that the merchant selects.
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const IN_TIME = { timeout: 15_000, interval: 200 };
const SUMMER = gid("Collection", 1);
const LIST = `collections/${encodeURIComponent(SUMMER)}/products`;
const [UK, US, EU] = [1, 2, 3].map((id) => gid("Market", id)) as [string, string, string];
const product = (id: number) => gid("Product", id);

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
  shop = await installShop(server, shopify, "market-rules.myshopify.com", {
    locales: [{ locale: "en", published: true }],
    markets: [
      { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
      { id: 2, countries: ["US", "CA"], currency: "USD", rate: 2 },
      { id: 3, countries: ["DE", "FR"], currency: "EUR", rate: 1 },
    ],
    backupRegion: "GB",
    definitions: [],
    products: ["Shirt one", "Shirt two", "Shirt three"].map((title, index) => ({
      id: index + 1,
      title,
    })),
    collections: [{ id: 1, title: "Summer", productIds: [1, 2, 3] }],
  });
  for (const market of [UK, US, EU]) {
    await vi.waitFor(async () => expect((await shop.get(LIST, { market })).total).toBe(3), IN_TIME);
  }
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

const save = (...rules: object[]) => shop.send("PUT", "rules/draft", { rules });
const idsOf = ({ products }: Pick<Results, "products">) =>
  products.map(({ id }) => Number(id.split("/").pop()));
const BOTH = { queries: ["shirt"], collections: [SUMMER] };
const draftIn = async (market: string, path = LIST, query: Parameters = {}) =>
  idsOf(await shop.get(path, { market, rules: "draft", ...query }, shop.secretKey));

it("operates only in its markets: in a collection, in a search and in the suggestions", async () => {
  const rules = [{ ...BOTH, markets: [US, EU], pin: [product(3)] }];
  const saved = await save(...rules);
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toMatchObject({ rules });
  for (const [path, query] of [
    [LIST, {}],
    ["search", { q: "shirt" }],
    ["autocomplete", { q: "shirt" }],
  ] as const) {
    const firstIn = async (market: string) => (await draftIn(market, path, query))[0];
    expect(await firstIn(US), path).toBe(3);
    expect(await firstIn(EU), path).toBe(3);
    expect(await firstIn(UK), path).not.toBe(3);
  }
});

it("operates for a shopper with the country, after the publication", async () => {
  const saved = await save({ ...BOTH, markets: [EU], pin: [product(3)] });
  const { version } = (await saved.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  const firstFrom = async (country: string) => {
    const query = new URLSearchParams({ country, locale: "en" });
    const answer = await shop.send("GET", `${LIST}?${query}`, undefined, shop.publicKey);
    expect(answer.status).toBe(200);
    return idsOf((await answer.json()) as Results)[0];
  };
  await expect.poll(() => firstFrom("DE"), IN_TIME).toBe(3);
  expect(await firstFrom("FR")).toBe(3);
  expect(await firstFrom("US")).toBe(1);
  // This country has no market, so its shoppers get the market of the backup region.
  expect(await firstFrom("JP")).toBe(1);
});

it("joins a rule for one market with a rule for all markets, and the first one wins", async () => {
  const forAll = { ...BOTH, pin: [product(2)] };
  const forUs = { ...BOTH, markets: [US], pin: [product(3)] };
  await save(forUs, forAll);
  expect(await draftIn(US)).toEqual([3, 2, 1]);
  expect(await draftIn(UK)).toEqual([2, 1, 3]);
  await save(forAll, forUs);
  expect(await draftIn(US)).toEqual([2, 3, 1]);
  await save(forAll, { ...BOTH, markets: [UK], hide: [{ products: [product(1)] }] });
  expect(await draftIn(UK)).toEqual([2, 3]);
  expect(await draftIn(US)).toEqual([2, 1, 3]);
});

it("does nothing for a market that does not exist", async () => {
  expect((await save({ ...BOTH, markets: [gid("Market", 99)], pin: [product(3)] })).status).toBe(
    200,
  );
  for (const market of [UK, US, EU]) expect(await draftIn(market)).toEqual([1, 2, 3]);
});

it("tells the merchant which rules of a list operate in a different market", async () => {
  const later = { startsAt: "2030-01-01T00:00:00Z" };
  await save(
    { ...BOTH, pin: [product(1)] },
    { ...BOTH, markets: [US], pin: [product(2)] },
    { ...BOTH, markets: [UK], ...later, pin: [product(3)] },
    // The market is the reason also when the time is different too.
    { ...BOTH, markets: [US], ...later, pin: [product(3)] },
  );
  const places = async (path: string, query: Record<string, string>) => {
    const answer = await shop.send(
      "GET",
      `preview/${path}?${new URLSearchParams({ locale: "en", ...query })}`,
    );
    return ((await answer.json()) as { draft: object }).draft;
  };
  for (const [path, query] of [
    [LIST, {}],
    ["search", { q: "shirts" }],
  ] as const) {
    expect(await places(path, { market: UK, ...query })).toMatchObject({
      rules: [0],
      otherTimes: [2],
      otherMarkets: [1, 3],
    });
    expect(await places(path, { country: "CA", ...query })).toMatchObject({
      rules: [0, 1],
      otherTimes: [3],
      otherMarkets: [2],
    });
  }
  await save({ ...BOTH, pin: [product(1)] });
  expect(await places(LIST, { market: UK })).not.toHaveProperty("otherMarkets");
});

it("limits the rules of a list in each market, and not in all markets together", async () => {
  const pin = [product(1)];
  const forAll = { ...BOTH, pin };
  const forOne = (...markets: string[]) => ({ ...BOTH, markets, pin });
  const five = (rule: object) => Array.from({ length: 5 }, () => rule);
  const isAccepted = async (...rules: object[]) => {
    const answer = await save(...rules);
    if (answer.status === 200) return true;
    expect(answer.status).toBe(400);
    expect(((await answer.json()) as { error: string }).error).toContain(
      "5 rules at the same time",
    );
    return false;
  };
  expect(await isAccepted(...five(forOne(UK)), ...five(forOne(US, EU)))).toBe(true);
  expect(await isAccepted(...five(forOne(UK)), forOne(US, UK))).toBe(false);
  expect(await isAccepted(...five(forOne(UK)), forAll)).toBe(false);
  expect(await isAccepted(forAll, ...five(forOne(UK)))).toBe(false);
  // One rule stops at the time when a different one of the same market starts.
  const time = "2030-01-01T00:00:00Z";
  const four = five(forOne(UK)).slice(1);
  const [before, after] = [
    { ...forOne(UK), endsAt: time },
    { ...forOne(UK), startsAt: time },
  ];
  expect(await isAccepted(...four, before, after)).toBe(true);
  expect(await isAccepted(...four, before, after, { ...forAll, startsAt: time })).toBe(false);
  // After one of the five stops, the market still has four.
  const later = { ...forAll, startsAt: time };
  expect(await isAccepted(...four, before, later)).toBe(true);
  expect(await isAccepted(...four, before, later, later)).toBe(false);
});

it("keeps the market when more than 5 rules are for texts that are equal only in German", async () => {
  const rule = (text: string, market: string, id: number) => ({
    ...{ queries: [text], markets: [market], pin: [product(id)] },
  });
  await save(
    rule("shirt", US, 3),
    ...["shirter", "shirter", "shirter"].map((text) => rule(text, UK, 1)),
    // The rules of the exact text come first.
    ...["shirt", "shirt", "shirt"].map((text) => rule(text, UK, 2)),
  );
  const inGerman = (market: string) => draftIn(market, "search", { q: "shirt", locale: "de" });
  expect(await inGerman(UK)).toEqual([2, 1, 3]);
  expect((await inGerman(US))[0]).toBe(3);
});

it("refuses markets that cannot be right", async () => {
  const pin = [product(1)];
  const many = Array.from({ length: 51 }, (_, index) => gid("Market", index));
  for (const markets of [[], [US, US], many, US, [1], [""]]) {
    const answer = await save({ ...BOTH, markets, pin });
    expect(answer.status, JSON.stringify(markets).slice(0, 80)).toBe(400);
    expect(((await answer.json()) as { error: string }).error).toContain("markets");
  }
});
