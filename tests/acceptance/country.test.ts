// UMA-336: a storefront knows the country of a shopper, but not the ID of a market.
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestMarket, type TestStore } from "./shopify-store.ts";

const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [
    { id: 1, countries: ["DE", "FR", "IT"], currency: "EUR", rate: 2 },
    // On Shopify, the most specific market wins, so a shopper in Germany is not in the market above.
    { id: 2, countries: ["DE"], currency: "EUR", rate: 3 },
    { id: 3, countries: ["GB", "IE"], currency: "GBP", rate: 1 },
    { id: 4, countries: ["JP"], currency: "JPY", rate: 100, isActive: false },
  ],
  backupRegion: "GB",
  definitions: [],
  products: [
    { id: 1, title: "Red shirt", variants: [{ value: "Default Title", price: 10 }] },
    { id: 2, title: "Blue shirt", notIn: [2], variants: [{ value: "Default Title", price: 10 }] },
  ],
  collections: [{ id: 1, title: "All", productIds: [1, 2] }],
};
const [EUROPE, GERMANY, BRITAIN] = STORE.markets as [TestMarket, TestMarket, TestMarket];
const AMERICA: TestMarket = { id: 6, countries: ["US"], currency: "USD", rate: 5 };
const COLLECTION = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;

interface ComparisonDriver {
  /** Starts the regular comparison with Shopify now. */
  requestComparison(databaseUrl: string, shop: string, type: "recent" | "full"): Promise<void>;
}

let database: TestDatabase;
let engine: TestEngine;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;
/** The backup region of this store is in no active market. */
let other: Shop;

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    startOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "country.myshopify.com", STORE);
  other = await installShop(server, shopify, "other.myshopify.com", {
    ...STORE,
    backupRegion: "JP",
  });
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});
it("has an index of both stores", { timeout: 60_000 }, async () => {
  for (const one of [shop, other]) {
    // The places in the collections come into the index after the products.
    const totals = () =>
      Promise.all(
        ["search", COLLECTION].map(async (path) => {
          const response = await one.search(path, { market: gid("Market", 3) });
          return ((await response.json()) as Results).total;
        }),
      );
    await expect.poll(totals, { timeout: 30_000 }).toEqual([2, 2]);
  }
});

/** Without a market, as a storefront that knows only the country. */
const inCountry = (country: string, path = "search", more: Parameters = {}, one = shop) =>
  one.get(path, { market: [], country, ...more });
const inMarket = (id: number, path = "search", more: Parameters = {}) =>
  shop.get(path, { market: gid("Market", id), ...more });
const priceOf = (results: Results) =>
  (results.products[0] as { price?: { min: string; currency: string } }).price;

it("gives the products and the prices of the market of the country", async () => {
  for (const [country, market, price] of [
    ["FR", 1, { min: "20", currency: "EUR" }],
    ["DE", 2, { min: "30", currency: "EUR" }],
    ["GB", 3, { min: "10", currency: "GBP" }],
    ["IE", 3, { min: "10", currency: "GBP" }],
    // Some services give small letters.
    ["fr", 1, { min: "20", currency: "EUR" }],
  ] as const) {
    const results = await inCountry(country, "search", { q: "shirt" });
    expect(results, country).toEqual(await inMarket(market, "search", { q: "shirt" }));
    expect(priceOf(results), country).toMatchObject(price);
    expect(results.total, country).toBe(market === 2 ? 1 : 2);
  }
});

it("operates in each list for shoppers, together with the filters and the counts", async () => {
  const filters = { "filter.price.min": "25", count: ["available", "price"] };
  for (const [path, more] of [
    ["search", { sort: "price_asc", ...filters }],
    ["autocomplete", { q: "shi" }],
    [COLLECTION, filters],
  ] as const) {
    const results = await inCountry("DE", path, more);
    expect(results, path).toEqual(await inMarket(2, path, more));
    expect(results.products, path).toHaveLength(1);
  }
});

it("gives the market of the backup region to a country without a market", async () => {
  // A market that is not active has no shoppers. "XX" and "T1" come from services that do not know
  // the country.
  for (const country of ["US", "JP", "XX", "T1"]) {
    expect(await inCountry(country), country).toEqual(await inMarket(3));
  }
  const refused = await other.search("search", { market: [], country: "US" });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: expect.stringContaining("country") });
  expect((await inCountry("FR", "search", {}, other)).total).toBe(2);
});

it("needs one of the two parameters, and refuses a wrong country", async () => {
  for (const parameters of [
    { market: [] },
    { market: gid("Market", 1), country: "FR" },
    { market: [], country: ["FR", "DE"] },
    ...["", "F", "FRA", "F R", "france", "é1", "*"].map((country) => ({ market: [], country })),
  ]) {
    for (const path of ["search", "autocomplete", COLLECTION]) {
      const response = await shop.search(path, { q: "shirt", ...parameters });
      expect(response.status, `${path} ${JSON.stringify(parameters)}`).toBe(400);
      expect(await response.json()).toEqual({ error: expect.stringMatching(/./) });
    }
  }
});

const TEST_MS = 60_000;
/** The server reads the markets of a store again after some seconds. */
const waitForServer = () => sleep(6000);
// `expect.poll` does not operate in tests that run together.
const waitUntil = (message: string, isTrue: () => Promise<boolean>) =>
  vi.waitFor(async () => expect(await isTrue(), message).toBe(true), {
    timeout: 30_000,
    interval: 50,
  });

/** Gives a store with these markets, and the tools to change them. */
async function installMarkets(name: string, markets: TestMarket[], backupRegion = "GB") {
  const domain = `${name}.myshopify.com`;
  const products = STORE.products.map((product) => ({ ...product, notIn: [] }));
  const store = { ...STORE, products, markets, backupRegion };
  const one = await installShop(server, shopify, domain, store);
  const readState = async () =>
    ((await (await server.readImport(domain)).json()) as { state: string }).state;
  /** Gives the number of products and the first price, as "2 for 20 EUR". */
  const find = async (country: string) => {
    const results = await inCountry(country, "search", {}, one);
    const price = priceOf(results);
    return `${results.total} for ${price?.min} ${price?.currency}`;
  };
  await waitUntil("the import is done", async () => (await readState()) === "done");
  await waitUntil(
    "the index is ready",
    async () => (await inCountry("FR", "search", {}, one)).total === 2,
  );

  const { source } = one;
  /** Starts the comparison with Shopify. An import with the new markets follows. */
  async function setMarkets(next: TestMarket[], backup = backupRegion) {
    source.store = { ...source.store, markets: next, backupRegion: backup };
    const file = new URL("../../packages/shopify/src/acceptance-driver.ts", import.meta.url);
    const { driver } = (await import(file.href)) as { driver: ComparisonDriver };
    await driver.requestComparison(database.url, domain, "recent");
  }
  /** Shopify has started to make the file of the products, but does not give it. */
  async function setMarketsAndHold(next: TestMarket[], backup?: string) {
    const { length } = source.operations;
    source.isHeld = true;
    await setMarkets(next, backup);
    await waitUntil("an import starts", async () => source.operations.length > length);
  }
  return { source, find, readState, setMarkets, setMarketsAndHold };
}

// Each of these tests has its own store and waits most of the time, so they run together.
describe.concurrent("when the markets change", () => {
  it("moves the shoppers to a new market only when it has its products", {
    timeout: TEST_MS,
  }, async () => {
    const store = await installMarkets("new-market", [EUROPE, BRITAIN], "DE");
    expect(await store.find("DE")).toBe("2 for 20 EUR");

    await store.setMarketsAndHold([EUROPE, GERMANY, BRITAIN]);
    await waitForServer();
    // Germany is also the backup region, so the shoppers in the United States are in its market.
    for (const country of ["DE", "US", "FR"]) {
      expect(await store.find(country), country).toBe("2 for 20 EUR");
    }
    store.source.isHeld = false;
    const answers = new Set<string>();
    await waitUntil("Germany has its own prices", async () => {
      const answer = await store.find("DE");
      answers.add(answer);
      return answer === "2 for 30 EUR";
    });
    expect(answers, "no shopper gets a part of the products").toEqual(
      new Set(["2 for 20 EUR", "2 for 30 EUR"]),
    );
    expect(await store.find("US")).toBe("2 for 30 EUR");
    expect(await store.find("FR")).toBe("2 for 20 EUR");

    // The end of an import sets the time of the next comparison, and the request would get lost.
    await waitUntil("the import is done", async () => (await store.readState()) === "done");
    // The other market already has its products.
    await store.setMarketsAndHold([EUROPE, BRITAIN]);
    for (const country of ["DE", "US"]) {
      await waitUntil(country, async () => (await store.find(country)) === "2 for 20 EUR");
    }
    store.source.isHeld = false;
  });

  it("keeps the shoppers in their market when the import of a new one fails", {
    timeout: TEST_MS,
  }, async () => {
    const store = await installMarkets("failed-import", [EUROPE, BRITAIN]);
    store.source.hasBulkAccess = false;
    await store.setMarkets([EUROPE, GERMANY, BRITAIN, AMERICA], "US");
    await waitUntil("the import fails", async () => (await store.readState()) === "failed");
    await waitForServer();
    expect(await store.find("DE")).toBe("2 for 20 EUR");
    for (const country of ["US", "BR"]) expect(await store.find(country)).toBe("2 for 10 GBP");
  });

  it("keeps the shoppers in the market of the backup region until their new market is complete", {
    timeout: TEST_MS,
  }, async () => {
    const store = await installMarkets("new-country", [EUROPE, BRITAIN]);
    // The new market is also for the countries without a market.
    await store.setMarketsAndHold([EUROPE, BRITAIN, AMERICA], "US");
    await waitForServer();
    for (const country of ["US", "BR"]) expect(await store.find(country)).toBe("2 for 10 GBP");
    store.source.isHeld = false;
    for (const country of ["US", "BR"]) {
      await waitUntil(country, async () => (await store.find(country)) === "2 for 50 USD");
    }
  });

  it("moves the shoppers of a replaced market when the products are there", {
    timeout: TEST_MS,
  }, async () => {
    const store = await installMarkets("replaced", [EUROPE, BRITAIN]);
    await store.setMarketsAndHold([EUROPE, { ...BRITAIN, id: 7, rate: 4 }]);
    await waitForServer();
    expect(await store.find("GB")).toBe("2 for 10 GBP");

    // Shopify gives the products, but not yet the collections.
    const { source } = store;
    const { length } = source.operations;
    source.isHeld = false;
    await waitUntil("the products", async () => source.operations.at(-1)?.status === "COMPLETED");
    source.isHeld = true;
    await waitUntil("the collections", async () => source.operations.length > length);
    for (const country of ["GB", "BR"]) {
      await waitUntil(country, async () => (await store.find(country)) === "2 for 40 GBP");
    }
    expect(await store.readState()).toBe("running");
    source.isHeld = false;
  });

  it("keeps the shoppers of a country that moves out of a market that stays", {
    timeout: TEST_MS,
  }, async () => {
    const eurozone = { ...EUROPE, countries: ["DE", "FR"] };
    const store = await installMarkets("moved-country", [eurozone, BRITAIN], "DE");
    await store.setMarketsAndHold([{ ...EUROPE, countries: ["FR"] }, GERMANY, BRITAIN]);
    await waitForServer();
    for (const country of ["DE", "BR", "FR"]) {
      expect(await store.find(country), country).toBe("2 for 20 EUR");
    }
    store.source.isHeld = false;
    for (const country of ["DE", "BR"]) {
      await waitUntil(country, async () => (await store.find(country)) === "2 for 30 EUR");
    }
    expect(await store.find("FR")).toBe("2 for 20 EUR");
  });

  it("keeps the shoppers when a removed market comes back after a failed import", {
    timeout: TEST_MS,
  }, async () => {
    const store = await installMarkets("market-again", [EUROPE, BRITAIN]);
    store.source.hasBulkAccess = false;
    await store.setMarkets([EUROPE, { ...BRITAIN, id: 7, rate: 4 }, AMERICA], "US");
    await waitUntil("the import fails", async () => (await store.readState()) === "failed");
    store.source.hasBulkAccess = true;
    await store.setMarketsAndHold([EUROPE, BRITAIN, AMERICA], "US");
    await waitForServer();
    for (const country of ["US", "BR", "IE", "GB"]) {
      expect(await store.find(country), country).toBe("2 for 10 GBP");
    }
    store.source.isHeld = false;
    await waitUntil("America", async () => (await store.find("BR")) === "2 for 50 USD");
    expect(await store.find("IE")).toBe("2 for 10 GBP");
  });

  it("has the prices of a market also when a smaller market has some of its countries", {
    timeout: TEST_MS,
  }, async () => {
    const world = { id: 5, countries: ["FR", "US", "CA"], currency: "USD", rate: 5 };
    const eurozone = { ...EUROPE, countries: ["DE", "FR"] };
    const { find } = await installMarkets("overlap", [eurozone, GERMANY, world], "US");
    expect(await find("FR")).toBe("2 for 20 EUR");
    expect(await find("DE")).toBe("2 for 30 EUR");
    expect(await find("CA")).toBe("2 for 50 USD");
    expect(await find("JP")).toBe("2 for 50 USD");
  });
});

// This test stops the writes of all stores, so it runs alone.
it("keeps the shoppers in their market while the index accepts no products", {
  timeout: TEST_MS,
}, async () => {
  const store = await installMarkets("old-index", [EUROPE, BRITAIN]);
  /** The engine does this itself when its disk is almost full. Searches continue. */
  const setWrites = async (areRefused: boolean) => {
    const response = await fetch(`${engine.url}/primrow-*/_settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ "index.blocks.write": areRefused }),
    });
    expect(response.status).toBe(200);
  };
  const { source } = store;
  const importMarkets = async (markets: TestMarket[]) => {
    const { length } = source.operations;
    await store.setMarkets(markets);
    await waitUntil("an import starts", async () => source.operations.length > length);
    await waitUntil("the import is done", async () => (await store.readState()) === "done");
  };
  await setWrites(true);
  try {
    await importMarkets([EUROPE, GERMANY, BRITAIN]);
    // This import saves the same products again.
    await importMarkets([EUROPE, GERMANY, BRITAIN, AMERICA]);
    await waitForServer();
    expect(await store.find("DE")).toBe("2 for 20 EUR");
    expect(await store.find("US")).toBe("2 for 10 GBP");
  } finally {
    await setWrites(false);
  }
  await waitUntil("Germany", async () => (await store.find("DE")) === "2 for 30 EUR");
  await waitUntil("America", async () => (await store.find("US")) === "2 for 50 USD");
});
