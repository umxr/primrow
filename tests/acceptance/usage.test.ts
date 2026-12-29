// UMA-384: Primrow counts the searches and the products of each store, for the plans.
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { avoidMidnight } from "./midnight.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";
import { type SlowEngine, startSlowEngine } from "./slow-engine.ts";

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
let engine: SlowEngine;
let shopify: FalseShopify;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch().then(({ url }) => startSlowEngine(url)),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close(), engine?.close()]);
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

it("counts each page that a shopper got while the server stopped", {
  timeout: 2 * TEST_MS,
}, async () => {
  await avoidMidnight(TEST_MS);
  const shop = await newShop();
  let pages = 0;
  const shopper = async () => {
    // The loop ends when the server takes no more connections.
    while ((await shop.search("search", { q: "snow" }).catch(() => undefined))?.ok) pages++;
  };
  const shoppers = Array.from({ length: 16 }, shopper);
  await sleep(500);
  const start = performance.now();
  await server.stop();
  expect(performance.now() - start, "it does not wait for the time limit").toBeLessThan(3000);
  await Promise.all(shoppers);
  expect(pages).toBeGreaterThan(16);
  await server.start();
  expect((await readUsage(shop)).months[0]?.searches).toBe(pages);
});

it("counts the pages that the server still had to make when the stop started", {
  timeout: 2 * TEST_MS,
}, async () => {
  await avoidMidnight(TEST_MS);
  const shop = await newShop();
  // These clients keep their connection for the next page, as a proxy does.
  let answer = () => {};
  engine.held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const pages = ["slow snow", "slow boots"].map((q) => shop.search("search", { q }));
  await vi.waitFor(() => expect(engine.running).toBe(2));
  const start = performance.now();
  const stopped = server.stop();
  await sleep(300);
  answer();
  const answers = await Promise.all(pages);
  await stopped;
  const time = performance.now() - start;
  await server.start();
  expect(answers.map(({ status }) => status)).toEqual([200, 200]);
  expect(time, "it does not wait for the time limit").toBeLessThan(2000);
  expect((await readUsage(shop)).months[0]?.searches).toBe(2);
});

it("keeps the count also when a client holds its connection during the stop", {
  timeout: 2 * TEST_MS,
}, async () => {
  await avoidMidnight(TEST_MS);
  const shop = await newShop();
  // The server gives a client that does not complete its request some seconds, and then ends.
  const { hostname, port } = new URL(server.url);
  const client = connect(Number(port), hostname);
  client.on("error", () => {});
  await new Promise<void>((resolve) => client.write("GET /healthz HTTP/1.1\r\n", () => resolve()));
  await ask(shop, 7, "search", { q: "snow" });
  await server.stop();
  client.destroy();
  await server.start();
  expect((await readUsage(shop)).months[0]?.searches).toBe(7);
});

it("counts no page that the shopper did not wait for", { timeout: 2 * TEST_MS }, async () => {
  const shop = await newShop();
  await ask(shop, 3, "autocomplete", { q: "sno" });
  const place = new URLSearchParams({ q: "snow", market: gid("Market", 1), locale: "en" });
  const head = await fetch(`${server.url}/v1/search?${place}`, {
    method: "HEAD",
    headers: { authorization: `Bearer ${shop.publicKey}` },
  });
  expect(head.status).toBe(200);
  await vi.waitFor(
    async () =>
      expect((await readUsage(shop)).months).toMatchObject([{ searches: 0, suggestions: 3 }]),
    SAVED,
  );
});

it("gives the products also when it cannot save the count, and saves it later", {
  timeout: 2 * TEST_MS,
}, async () => {
  await avoidMidnight(TEST_MS);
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
  await vi.waitFor(async () => expect((await readUsage(shop)).months[0]?.searches).toBe(10), SAVED);
});

it("tells the use only to the people of the store", { timeout: 2 * TEST_MS }, async () => {
  const shop = await newShop();
  expect((await shop.send("GET", "usage", undefined, shop.publicKey)).status).toBe(403);
  expect((await fetch(`${server.url}/v1/usage`)).status).toBe(401);
});
