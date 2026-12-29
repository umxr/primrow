// UMA-382: large requests cannot fill the memory of the server, because it has the data of many stores.
import { once } from "node:events";
import { type ClientRequest, request } from "node:http";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const MB = 1_000_000;
const TOO_MANY = "Too many large requests at the same time";

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;
let other: Shop;

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
  const store = {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: "Shirt" }],
    collections: [],
  };
  shop = await installShop(server, shopify, "large-one.myshopify.com", store);
  other = await installShop(server, shopify, "large-two.myshopify.com", store);
  // The import and the index need some seconds.
  await vi.waitFor(async () => {
    expect((await shop.search("search", { q: "shirt" })).status).toBe(200);
  }, 60_000);
}, 120_000);
afterAll(async () => {
  await server?.crash();
  await Promise.all([shopify?.close(), database?.stop()]);
});

let open: ClientRequest[] = [];
afterEach(() => {
  for (const one of open) one.destroy();
  open = [];
});

/** Starts requests, and sends only a part of each body. Gives those that the server refused. */
async function hold(
  count: number,
  method: string,
  path: string,
  headers: Record<string, string | number>,
) {
  const refused: number[] = [];
  const started = Array.from({ length: count }, async () => {
    const one = request(server.url + path, { method, headers, agent: false });
    open.push(one);
    one.on("error", () => {});
    one.on("response", (response) => {
      refused.push(response.statusCode ?? 0);
      response.resume();
    });
    one.write("x".repeat(100));
    await once(one, "socket");
  });
  await Promise.all(started);
  return refused;
}
const bearer = ({ secretKey }: Shop) => ({ authorization: `Bearer ${secretKey}` });
/** Is larger than a small request. */
const large = (name: string) => ({
  rules: Array.from({ length: 200 }, (_, id) => ({
    queries: [`${name} ${id} ${"word ".repeat(15)}`.trim()],
    pin: ["1"],
  })),
});
const saveLarge = ({ secretKey }: Shop) =>
  fetch(`${server.url}/v1/rules/draft`, {
    method: "PUT",
    headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
    body: JSON.stringify(large("shirt")),
  });

it("keeps the large requests of one store away from the other stores", async () => {
  const held = await hold(30, "PUT", "/v1/rules/draft", { ...bearer(shop), "content-length": MB });
  // The store can have 20 MB in memory, and each of the others gets an answer immediately.
  await vi.waitFor(() => expect(held).toEqual(Array(10).fill(429)));
  const refused = await saveLarge(shop);
  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({ error: TOO_MANY });
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  expect((await saveLarge(other)).status, "a different store").toBe(200);
  expect((await shop.send("PUT", "rules/draft", { rules: [] })).status, "a small one").toBe(200);
  expect((await shop.search("search", { q: "shirt" })).status).toBe(200);

  // The memory comes back when the clients go away.
  for (const one of open) one.destroy();
  await vi.waitFor(async () => expect((await saveLarge(shop)).status).toBe(200), 5000);
});

it("refuses many bodies without a length before it knows the key", async () => {
  // A client that does not tell the length can send as much as the endpoint permits.
  const refused = await hold(80, "PUT", "/v1/rules/draft", {});
  await vi.waitFor(() => expect(refused.length).toBeGreaterThan(0));
  expect(new Set(refused)).toEqual(new Set([503]));
  expect((await saveLarge(shop)).status, "a client that tells the length").toBe(200);
  expect((await server.sendWebhook(shop.domain, "products/update", { id: 1 })).status).toBe(200);

  for (const one of open) one.destroy();
  const withoutLength = () =>
    fetch(`${server.url}/v1/rules/draft`, {
      method: "PUT",
      headers: { ...bearer(shop), "content-type": "application/json" },
      body: new Blob([JSON.stringify(large("belt"))]).stream(),
      duplex: "half",
    } as RequestInit);
  await vi.waitFor(async () => expect((await withoutLength()).status).toBe(200), 5000);
});

it("refuses many webhooks at the same time, so that Shopify sends them again", async () => {
  const refused = await hold(80, "POST", "/shopify/webhooks", { "content-length": MB });
  await vi.waitFor(() => expect(refused.length).toBeGreaterThan(0));
  expect(new Set(refused)).toEqual(new Set([503]));
  expect((await saveLarge(shop)).status, "a merchant can still work").toBe(200);

  for (const one of open) one.destroy();
  await vi.waitFor(async () => {
    const answer = await server.sendWebhook(shop.domain, "products/update", { id: 1 });
    expect(answer.status).toBe(200);
  }, 5000);
});

it("gives a short answer to a body with many faults", async () => {
  const filters = [
    { name: "option.Color", groups: [{ value: "Blue", values: Array(90_000).fill(0) }] },
  ];
  const refused = await shop.send("PUT", "filters", { filters });
  expect(refused.status).toBe(400);
  const { error } = (await refused.json()) as { error: string };
  expect(error).toContain("filters.0.groups.0.values.0");
  expect(error.length).toBeLessThan(20_000);
});
