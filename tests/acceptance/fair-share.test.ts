// UMA-343: one client cannot use so much of the search engine that the others wait for it.
import { once } from "node:events";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const TEST_MS = 60_000;
/** The engine needs this time for each search with the word "slow". */
const SLOW_MS = 200;
const market = gid("Market", 1);

/** An engine that is slow for some searches, and that knows how many of them run now. */
interface SlowEngine {
  url: string;
  running: number;
  /** The largest number that ran at the same time. */
  most: number;
  /** The engine answers the slow searches only after the end of this promise. */
  held: Promise<void> | undefined;
  close(): Promise<void>;
}

async function startSlowEngine(engineUrl: string): Promise<SlowEngine> {
  const state: Pick<SlowEngine, "running" | "most" | "held"> = {
    running: 0,
    most: 0,
    held: undefined,
  };
  const proxy: Server = createServer(async (incoming, answer) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const isSlow = incoming.url?.includes("_search") && body.includes("slow");
    if (isSlow) {
      state.most = Math.max(state.most, ++state.running);
      await sleep(SLOW_MS);
      await state.held;
      state.running--;
    }
    const { method, headers } = incoming;
    request(new URL(incoming.url ?? "/", engineUrl), { method, headers }, (result) => {
      answer.writeHead(result.statusCode ?? 500, result.headers);
      result.pipe(answer);
    })
      .on("error", () => answer.destroy())
      .end(body);
  }).listen(0, "127.0.0.1");
  await once(proxy, "listening");
  return Object.assign(state, {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    async close() {
      proxy.closeAllConnections();
      proxy.close();
      await once(proxy, "close");
    },
  });
}

let database: TestDatabase;
let engine: TestEngine;
let slowEngine: SlowEngine;
let shopify: FalseShopify;
/** One proxy is in front of this server, and tells the address of each shopper. */
let server: PrimrowServer;
let busy: Shop;
let quiet: Shop;

interface Answer {
  status: number;
  ms: number;
}
interface Shop {
  key: string;
  secretKey: string;
  /** Gives the status and the time of the answer. `address` is the list that the proxy sends. */
  search(q: string, address: string, key?: string): Promise<Answer>;
}

let shopCount = 0;
async function installShop(on: PrimrowServer): Promise<Shop> {
  const domain = `share-${++shopCount}.myshopify.com`;
  shopify.addShop(domain, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [
      { id: 1, title: "Tea" },
      { id: 2, title: "Slow tea" },
    ],
    collections: [],
  });
  expect((await on.openApp(domain)).status).toBe(200);
  const createKey = async (type: "public" | "secret") => {
    const body = JSON.stringify({ type, name: "Test" });
    const response = await on.asMerchant(domain, "/v1/keys", { method: "POST", body });
    return ((await response.json()) as { key: string }).key;
  };
  const [key, secretKey] = [await createKey("public"), await createKey("secret")];
  const read = (q: string, address: string, token = key) =>
    fetch(`${on.url}/v1/search?${new URLSearchParams({ q, market, locale: "en" })}`, {
      headers: { authorization: `Bearer ${token}`, "x-forwarded-for": address },
    });
  for (let tries = 0; ; tries++) {
    const { total } = (await (await read("tea", "")).json()) as { total?: number };
    if (total === 2) break;
    if (tries === 300) throw new Error("The store has no index");
    await sleep(100);
  }
  return {
    key,
    secretKey,
    async search(q, address, token) {
      const start = performance.now();
      const response = await read(q, address, token);
      await response.arrayBuffer();
      return { status: response.status, ms: performance.now() - start };
    },
  };
}

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    startOpenSearch(),
    startFalseShopify(),
  ]);
  slowEngine = await startSlowEngine(engine.url);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, slowEngine.url, settings);
  await server.start();
}, 300_000);
beforeAll(async () => {
  busy = await installShop(server);
  quiet = await installShop(server);
}, TEST_MS);

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close(), slowEngine?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

/** How many searches of the last attack have an answer. */
let attackAnswers = 0;

/** Starts many slow searches at the same time, and waits until the engine has some of them. */
async function attack(shop: Shop, addressOf: (request: number) => string, key?: string) {
  slowEngine.most = 0;
  attackAnswers = 0;
  const answers = Array.from({ length: 100 }, (_, i) =>
    shop.search("slow", addressOf(i), key).finally(() => attackAnswers++),
  );
  await expect.poll(() => slowEngine.running).toBeGreaterThan(0);
  return Promise.all(answers);
}

/**
 * Gives the status of a search that starts while the attack has all places that it can get. The
 * engine holds the attack, so its first answers come when the server refuses them after 1 second.
 * A search with an answer before them did not wait for a place or for the end of the attack.
 */
async function searchDuring(startAttack: () => Promise<unknown>, search: () => Promise<Answer>) {
  const { promise, resolve } = Promise.withResolvers<void>();
  slowEngine.held = promise;
  try {
    const attacked = startAttack();
    for (let seen = -1; seen < slowEngine.running || seen === 0; await sleep(100)) {
      seen = slowEngine.running;
    }
    const { status } = await search();
    const answersBefore = attackAnswers;
    resolve();
    // An attack that continues would disturb the next test.
    await attacked;
    expect(answersBefore).toBe(0);
    return status;
  } finally {
    resolve();
    slowEngine.held = undefined;
  }
}

it("lets a different shopper of the store search while one address sends many slow searches", {
  timeout: TEST_MS,
}, async () => {
  const status = await searchDuring(
    () => attack(busy, () => "192.0.2.1"),
    () => busy.search("tea", "192.0.2.2"),
  );
  expect(status).toBe(200);
  expect(slowEngine.most).toBeLessThanOrEqual(4);
});

it("tells the client to wait when its searches wait too long", { timeout: TEST_MS }, async () => {
  const answers = await attack(busy, () => "192.0.2.3");
  const statuses = answers.map(({ status }) => status);
  expect(new Set(statuses)).toEqual(new Set([200, 429]));
  for (const { ms } of answers) expect(ms).toBeLessThan(2500);
  expect((await busy.search("tea", "192.0.2.3")).status).toBe(200);
});

it("lets the shoppers of a different store search while one store has many addresses", {
  timeout: TEST_MS,
}, async () => {
  const status = await searchDuring(
    () => attack(busy, (i) => `198.51.100.${i}`),
    () => quiet.search("tea", "192.0.2.4"),
  );
  expect(status).toBe(200);
});

it("ignores an address that the client wrote itself", { timeout: TEST_MS }, async () => {
  // The proxy adds the real address at the end of the list.
  await attack(busy, (i) => `203.0.113.${i}, 192.0.2.5`);
  expect(slowEngine.most).toBeLessThanOrEqual(4);
});

it("counts the addresses of one IPv6 network as one client", { timeout: TEST_MS }, async () => {
  await attack(busy, (i) => `2001:db8:1:2::${i.toString(16)}`);
  expect(slowEngine.most).toBeLessThanOrEqual(4);
});

it("lets the server of a merchant search for many shoppers", { timeout: TEST_MS }, async () => {
  await attack(busy, () => "192.0.2.6", busy.secretKey);
  expect(slowEngine.most).toBeGreaterThan(4);
});

it("does not count the requests of one address for the other shoppers of the key", {
  timeout: TEST_MS,
}, async () => {
  const statusesOf = async (count: number, address: string) => {
    const answers = Array.from({ length: count }, () => quiet.search("tea", address));
    return (await Promise.all(answers)).map(({ status }) => status);
  };
  // Without a wait for the answers, so that a slow computer also sends them in a short time. Not all
  // at the same moment, because macOS resets new connections when more than 128 wait.
  const waves: Promise<number[]>[] = [];
  for (let wave = 0; wave < 5; wave++) {
    waves.push(statusesOf(100, "192.0.2.7"));
    await sleep(20);
  }
  const others = await statusesOf(20, "192.0.2.8");
  expect((await Promise.all(waves)).flat()).toContain(429);
  expect(new Set(others)).toEqual(new Set([200]));
});
