// UMA-382: large requests cannot fill the memory of the server, because it has the data of many stores.
import { createHmac } from "node:crypto";
import { Agent, type ClientRequest, request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const MB = 1_000_000;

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

/** Starts requests that never end. `finish` sends the last byte, and gives the status of each one. */
async function stall(
  count: number,
  [method, path]: [string, string],
  body: string,
  headersOf: (id: number) => Record<string, string | number>,
) {
  const answers = await Promise.all(
    Array.from({ length: count }, async (_, id) => {
      const headers = { "content-type": "application/json", ...headersOf(id) };
      const one = request(server.url + path, { method, headers, agent: false });
      open.push(one);
      const answer = new Promise<number>((resolve) => {
        one.on("error", () => resolve(0));
        one.on("response", (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        });
      });
      await new Promise((sent) => one.write(body.slice(0, -1), sent));
      return { one, answer };
    }),
  );
  return () => {
    for (const { one } of answers) one.end(body.slice(-1));
    return Promise.all(answers.map(({ answer }) => answer));
  };
}
/**
 * Holds many requests open during `work`, until the server refused at least one with this status. On a
 * busy computer, the last byte can come before the server read the first ones. It then needs no space
 * for a long time and correctly refuses none, so each new try waits longer.
 */
async function holdUntilRefused(
  status: number,
  start: (attempt: number) => ReturnType<typeof stall>,
  work: () => Promise<void>,
) {
  let statuses: number[] = [];
  for (let attempt = 1; attempt <= 8 && countOf(statuses, status) === 0; attempt++) {
    const finish = await start(attempt);
    await sleep(200 * attempt);
    await work();
    statuses = await finish();
  }
  expect(countOf(statuses, status), `requests with ${status}`).toBeGreaterThan(0);
  return statuses;
}
const countOf = (statuses: number[], status: number) =>
  statuses.filter((one) => one === status).length;
const bearer = ({ secretKey }: Shop) => ({ authorization: `Bearer ${secretKey}` });
/** JSON permits spaces at the end. */
const RULES = JSON.stringify({ rules: [] }).padEnd(0.9 * MB);
const SAVE: [string, string] = ["PUT", "/v1/rules/draft"];
const WEBHOOK: [string, string] = ["POST", "/shopify/webhooks"];
const saveLarge = (shop: Shop, init: object = { body: RULES }) =>
  fetch(`${server.url}/v1/rules/draft`, {
    method: "PUT",
    headers: { ...bearer(shop), "content-type": "application/json" },
    ...init,
  });
const withoutLength = { body: new Blob([RULES]).stream(), duplex: "half" };
/** A description of this size is usual for some products. */
const sendLargeWebhook = () =>
  server.sendWebhook(shop.domain, "products/update", { id: 1, text: "x".repeat(0.5 * MB) });

it("keeps the stalled saves of a store away from the other saves", async () => {
  // The server kept only a part of them, and it told the other clients to try again.
  const statuses = await holdUntilRefused(
    429,
    () => stall(30, SAVE, RULES, () => bearer(shop)),
    async () => {
      expect((await saveLarge(other)).status, "a different store").toBe(200);
      expect((await saveLarge(shop)).status, "the same store").toBe(200);
      expect((await shop.search("search", { q: "shirt" })).status).toBe(200);
    },
  );
  expect(countOf(statuses, 200)).toBeGreaterThan(0);
  expect(countOf(statuses, 200) + countOf(statuses, 429)).toBe(30);
});

it("keeps the stalled requests of the shoppers away from the saves", async () => {
  const finishSave = await stall(1, SAVE, RULES, () => bearer(shop));
  const events = JSON.stringify({ events: [] }).padEnd(49_000);
  const path = `/v1/events?key=${shop.publicKey}`;
  const addressOf = (id: number) => ({ "x-forwarded-for": `198.51.${id >> 8}.${id % 256}` });
  await holdUntilRefused(
    429,
    () => stall(300, ["POST", path], events, addressOf),
    async () => expect((await saveLarge(shop)).status).toBe(200),
  );
  expect(await finishSave()).toEqual([200]);
});

it("reads no body before the key is correct", async () => {
  const headers = { authorization: "Bearer sk_wrong" };
  const strangers = await stall(80, SAVE, RULES, (id) => (id % 2 ? {} : headers));
  expect((await saveLarge(shop)).status).toBe(200);
  expect((await saveLarge(shop, withoutLength)).status, "without a length").toBe(200);
  expect(countOf(await strangers(), 200)).toBe(0);
});

it("receives the webhooks while other clients hold many", async () => {
  // A stranger cannot sign a webhook, but the signature is of the full body.
  const addressOf = (attempt: number) => ({ "x-forwarded-for": `203.0.113.${attempt}` });
  // The limit of all together refuses with 503, and it takes the space from the client that uses most.
  const statuses = await holdUntilRefused(
    503,
    (attempt) => stall(80, WEBHOOK, "x".repeat(MB), () => addressOf(attempt)),
    async () => {
      expect((await sendLargeWebhook()).status, "a large one").toBe(200);
      const small = await server.sendWebhook(shop.domain, "products/update", { id: 1 });
      expect(small.status).toBe(200);
      expect((await saveLarge(shop)).status, "a merchant can still work").toBe(200);
    },
  );
  expect(countOf(statuses, 401) + countOf(statuses, 503)).toBe(80);
});

it("receives a slow webhook while a different client holds many newer ones", async () => {
  const body = JSON.stringify({ id: 1, text: "x".repeat(0.5 * MB) });
  const headers = {
    "x-shopify-topic": "products/update",
    "x-shopify-shop-domain": shop.domain,
    "x-shopify-triggered-at": new Date().toISOString(),
    "x-shopify-hmac-sha256": createHmac("sha256", "app-secret").update(body).digest("base64"),
  };
  const slow: (() => Promise<number[]>)[] = [];
  let id = 0;
  await holdUntilRefused(
    503,
    async () => {
      const address = { "x-forwarded-for": `203.0.113.${100 + ++id}` };
      slow.push(await stall(1, WEBHOOK, body, () => ({ ...headers, ...address })));
      await sleep(200);
      // Each network of this customer is a different client.
      return stall(80, WEBHOOK, "x".repeat(MB), (at) => ({
        "x-forwarded-for": `2001:db8:2:${at.toString(16)}::1`,
      }));
    },
    async () => {},
  );
  for (const finish of slow) expect(await finish()).toEqual([200]);
});

it("gives the memory back after each request", async () => {
  // All together are larger than each limit.
  for (let sent = 0; sent < 90; sent += 10) {
    const answers = await Promise.all(Array.from({ length: 10 }, sendLargeWebhook));
    expect(answers.map(({ status }) => status)).toEqual(Array(10).fill(200));
  }
  for (let sent = 0; sent < 15; sent++) expect((await saveLarge(shop)).status).toBe(200);
});

it("keeps the connection for the next request after it refuses one", async () => {
  const agent = new Agent({ keepAlive: true, maxSockets: 40 });
  const save = () =>
    new Promise<number>((resolve, reject) => {
      const headers = { ...bearer(shop), "content-type": "application/json" };
      const one = request(`${server.url}/v1/rules/draft`, { method: "PUT", headers, agent });
      one.on("error", reject);
      one.on("response", (response) => {
        response.resume().on("end", () => resolve(response.statusCode ?? 0));
      });
      one.end(RULES);
    });
  const statuses = await Promise.all(Array.from({ length: 120 }, save));
  agent.destroy();
  expect(countOf(statuses, 200)).toBeGreaterThan(0);
  expect(countOf(statuses, 200) + countOf(statuses, 429)).toBe(120);
});

it.each(["order-tracking", "collection-orders/1"])(
  "refuses a large body for %s, which needs none",
  async (path) => {
    const send = (init: object) =>
      fetch(`${server.url}/v1/${path}`, { method: "PUT", headers: bearer(shop), ...init });
    expect((await send({ body: RULES })).status).toBe(413);
    const refused = await send({ body: new Blob([RULES]).stream(), duplex: "half" });
    expect(refused.status).toBe(413);
    // The next request uses the same connection.
    expect(await refused.json()).toEqual({ error: "The request is too large" });
    expect((await send({ body: RULES })).status).toBe(413);
  },
);

it("gives a short answer to a body with many faults", async () => {
  const filters = [
    { name: "option.Color", groups: [{ value: "Blue", values: Array(90_000).fill(0) }] },
  ];
  const refused = await shop.send("PUT", "rules/draft", { rules: [], filters });
  expect(refused.status).toBe(400);
  const { error } = (await refused.json()) as { error: string };
  expect(error).toContain("filters.0.groups.0.values.0");
  expect(error.length).toBeLessThan(20_000);
});
