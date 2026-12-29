// UMA-384: Primrow counts the searches and the products of each store, for the plans.
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { avoidMidnight } from "./midnight.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";

const TEST_MS = 60_000;
/** The server saves the count each 10 seconds. */
const SAVED = { timeout: 25_000, interval: 250 };
const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [
    { id: 1, title: "Snow shovel" },
    { id: 2, title: "Snow boots" },
  ],
  collections: [{ id: 1, title: "Winter", productIds: [1] }],
};
const LIST = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  let engine: { url: string };
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

interface Usage {
  products: number;
  months: { month: string; searches: number; collections: number; suggestions: number }[];
}
async function readUsage(shop: Shop): Promise<Usage> {
  const answer = await shop.send("GET", "usage");
  expect(answer.status).toBe(200);
  return (await answer.json()) as Usage;
}
const thisMonth = () => new Date().toISOString().slice(0, 7);

/** Waits with the preview, because the preview does not count. */
async function newShop() {
  const shop = await installShop(server, shopify, `usage-${++shops}.myshopify.com`, STORE);
  await vi.waitFor(
    async () => {
      const place = new URLSearchParams({ market: gid("Market", 1), locale: "en" });
      const answer = await shop.send("GET", `preview/${LIST}?${place}`);
      expect(((await answer.json()) as { total: number }).total).toBe(1);
      const all = await shop.send("GET", `preview/search?q=snow&${place}`);
      expect(((await all.json()) as { total: number }).total).toBe(2);
    },
    { timeout: 30_000, interval: 200 },
  );
  return shop;
}
/** Asks for the same page many times, some at the same time. */
async function ask(shop: Shop, count: number, path: string, parameters = {}) {
  let left = count;
  const shopper = async () => {
    while (left-- > 0) expect((await shop.search(path, parameters)).status).toBe(200);
  };
  await Promise.all(Array.from({ length: 4 }, shopper));
}

it("counts each page that the shoppers get, and nothing else", {
  timeout: 2 * TEST_MS,
}, async () => {
  await avoidMidnight(TEST_MS);
  const [shop, other] = [await newShop(), await newShop()];
  await ask(shop, 230, "search", { q: "snow" });
  await ask(shop, 40, LIST);
  await ask(shop, 25, "autocomplete", { q: "sno" });
  await ask(other, 3, "search", { q: "boots" });

  // No shopper gets a page from these.
  expect((await shop.search("search", { q: "snow", page: "none" })).status).toBe(400);
  expect((await shop.search("search", { q: "snow" }, "pk_wrong")).status).toBe(401);
  expect((await shop.search("search", { q: "snow", rules: "draft" })).status).toBe(403);
  expect((await shop.search("search", { q: "snow", rules: "draft" }, shop.secretKey)).status).toBe(
    200,
  );

  const month = thisMonth();
  await vi.waitFor(
    async () =>
      expect(await readUsage(shop)).toEqual({
        products: 2,
        months: [{ month, searches: 230, collections: 40, suggestions: 25 }],
      }),
    SAVED,
  );
  await vi.waitFor(
    async () =>
      expect(await readUsage(other)).toEqual({
        products: 2,
        months: [{ month, searches: 3, collections: 0, suggestions: 0 }],
      }),
    SAVED,
  );
  // A later save must not count the same searches again.
  await sleep(11_000);
  expect((await readUsage(shop)).months[0]?.searches).toBe(230);
});

it("keeps the count when the server stops", { timeout: 2 * TEST_MS }, async () => {
  await avoidMidnight(TEST_MS);
  const shop = await newShop();
  expect((await readUsage(shop)).months).toEqual([]);
  await ask(shop, 7, "search", { q: "snow" });
  await server.stop();
  await server.start();
  expect((await readUsage(shop)).months[0]?.searches).toBe(7);
  await ask(shop, 2, "search", { q: "snow" });
  await server.stop();
  await server.start();
  expect((await readUsage(shop)).months[0]?.searches, "the sum of both runs").toBe(9);
});

it("gives the products also when it cannot save the count", { timeout: 2 * TEST_MS }, async () => {
  const shop = await newShop();
  await database.run("alter table store_usage rename to store_usage_away");
  try {
    await ask(shop, 5, "search", { q: "snow" });
    await vi.waitFor(
      () => expect(server.log).toContain("did not save the number of searches"),
      SAVED,
    );
    await ask(shop, 5, "search", { q: "snow" });
  } finally {
    await database.run("alter table store_usage_away rename to store_usage");
  }
});

it("tells the use only to the people of the store", { timeout: 2 * TEST_MS }, async () => {
  const shop = await newShop();
  expect((await shop.send("GET", "usage", undefined, shop.publicKey)).status).toBe(403);
  expect((await fetch(`${server.url}/v1/usage`)).status).toBe(401);
});
