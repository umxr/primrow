// UMA-333: a storefront searches with a public key, and only a secret key can change something.
import { once } from "node:events";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct, type TestStore } from "./shopify-store.ts";

const TEST_MS = 60_000;
/** The limit for a change, also for a key that the merchant deleted. */
const LIMIT_MS = 10_000;
const britain = gid("Market", 1);
const canada = gid("Market", 2);

/** The words of the public API. */
type Key = { id: string; type: "public" | "secret"; name: string; key?: string };
type Card = {
  id: string;
  handle?: string;
  title: string;
  vendor?: string;
  image?: { url: string; alt?: string };
  available: boolean;
  price?: { min: string; max: string; currency: string; compareAt?: string };
};
type Results = { products: Card[]; total: number; page: number };

let database: TestDatabase;
let engine: TestEngine;
let shopify: FalseShopify;
let server: PrimrowServer;

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    startOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url);
  await server.start();
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

const newStore = (products: TestProduct[]): TestStore => ({
  locales: [
    { locale: "en", published: true },
    { locale: "fr", published: true },
  ],
  markets: [
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["CA"], currency: "CAD", rate: 2 },
  ],
  definitions: [],
  products,
  collections: [],
});

let shopCount = 0;
async function installShop(products: TestProduct[]) {
  const domain = `api-${++shopCount}.myshopify.com`;
  shopify.addShop(domain, newStore(products));
  expect((await server.openApp(domain)).status).toBe(200);
  const createKey = async (type: Key["type"], name = "Test") => {
    const body = JSON.stringify({ type, name });
    const response = await server.asMerchant(domain, "/v1/keys", { method: "POST", body });
    expect(response.status).toBe(201);
    return (await response.json()) as Required<Key>;
  };
  const { key } = await createKey("public", "Storefront");
  const read = (parameters: Record<string, string> = {}) =>
    fetch(
      `${server.url}/v1/search?${new URLSearchParams({ key, market: britain, locale: "en", ...parameters })}`,
    );
  const search = async (parameters?: Record<string, string>) => {
    const response = await read(parameters);
    expect(response.status).toBe(200);
    return (await response.json()) as Results;
  };
  await expect
    .poll(async () => ((await (await read()).json()) as Results).total, { timeout: 30_000 })
    .toBe(products.length);
  return { domain, key, createKey, read, search };
}

/** Sends a request with a key in the header. */
const withKey = (key: string, path: string, init: RequestInit = {}) =>
  fetch(`${server.url}${path}`, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
  });
const idsOf = ({ products }: Results) => products.map(({ id }) => Number(id.split("/").at(-1)));

it("gives a page on a different origin all that a product card needs", {
  timeout: TEST_MS,
}, async () => {
  const { key, read, search } = await installShop([
    {
      id: 1,
      title: "Linen shirt",
      vendor: "Example",
      images: 2,
      option: { name: "Size" },
      variants: [
        { value: "S", price: 10.5, compareAt: 20 },
        { value: "M", price: 12 },
      ],
      translations: { fr: { title: "Chemise en lin" } },
    },
    { id: 2, title: "Linen hat", notIn: [2] },
    { id: 3, title: "Wool hat" },
  ]);

  // A browser sends such a request immediately. A request with a header needs one more before it.
  const response = await read({ q: "linen shirt" });
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(await response.json()).toEqual({
    products: [
      {
        id: gid("Product", 1),
        handle: "product-1",
        title: "Linen shirt",
        vendor: "Example",
        image: { url: "https://cdn.example.test/1-0.jpg", alt: "Image of Linen shirt" },
        available: true,
        price: { min: "10.5", max: "12", currency: "GBP", compareAt: "20" },
      },
    ],
    total: 1,
    page: 1,
  });

  const inCanada = await search({ q: "chemise", market: canada, locale: "fr" });
  expect(inCanada.products).toMatchObject([
    { title: "Chemise en lin", price: { min: "21", max: "24", currency: "CAD", compareAt: "40" } },
  ]);
  expect(idsOf(await search({ q: "linen", market: canada }))).toEqual([1]);
  expect((await search({ q: "linen", market: "unknown" })).total).toBe(0);
  // A language that the store does not have gives the default one, as for a missing translation.
  expect((await search({ q: "wool", locale: "de" })).products[0]?.title).toBe("Wool hat");

  const inHeader = await withKey(key, `/v1/search?q=wool&market=${britain}&locale=en`);
  expect(inHeader.status).toBe(200);
});

it("sorts by the price of the market, and gives each product on one page only", {
  timeout: TEST_MS,
}, async () => {
  // Many products have the same price, and one has no price that a sort can use before the others.
  const { read, search } = await installShop(
    Array.from({ length: 95 }, (_, index) => ({
      id: index + 1,
      title: `Sock ${index + 1}`,
      variants: [
        {
          value: "Default Title",
          price: 1 + (index % 7),
          fixed: index === 50 ? { 2: { price: 100 } } : {},
        },
      ],
    })),
  );
  const readAll = async (sort: string, market = britain) => {
    const pages: Results[] = [];
    for (const page of ["1", "2", "3", "4"]) {
      pages.push(await search({ q: "sock", sort, page, limit: "30", market }));
    }
    expect(pages.map(({ products }) => products.length)).toEqual([30, 30, 30, 5]);
    expect(pages.map(({ total, page }) => [total, page])).toEqual([1, 2, 3, 4].map((n) => [95, n]));
    const products = pages.flatMap(({ products }) => products);
    expect(new Set(products.map(({ id }) => id)).size).toBe(95);
    return products.map(({ price }) => Number(price?.min));
  };
  const rising = await readAll("price_asc");
  expect(rising).toEqual(rising.toSorted((a, b) => a - b));
  const falling = await readAll("price_desc");
  expect(falling).toEqual(falling.toSorted((a, b) => b - a));
  expect((await readAll("price_desc", canada))[0], "the price that only Canada has").toBe(100);
  await readAll("relevance");

  expect((await search({ q: "sock", page: "5", limit: "30" })).products).toEqual([]);
  for (const wrong of [
    { page: "0" },
    { page: "x" },
    { limit: "1000" },
    { page: "1000000" },
    { sort: "name" },
    { market: "" },
    { q: "a".repeat(5000) },
  ]) {
    const response = await read(wrong as Record<string, string>);
    expect(response.status, JSON.stringify(wrong).slice(0, 50)).toBe(400);
    expect(await response.json()).toEqual({ error: expect.any(String) });
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  }
  // The words of a shopper are never a command for the engine.
  for (const q of ['"', "sock AND (", "*", "a:b/[", "\\", "\0", "🧦", "sock~9999"]) {
    expect((await read({ q })).status, q).toBe(200);
  }
});

it("lets only the owner of a store change its keys", { timeout: TEST_MS }, async () => {
  const first = await installShop([{ id: 1, title: "Red cup" }]);
  const second = await installShop([{ id: 1, title: "Blue cup" }]);
  const secret = await first.createKey("secret", "Server");
  expect(first.key).toMatch(/^pk_/);
  expect(secret.key).toMatch(/^sk_/);

  const list = async (key: string) =>
    ((await (await withKey(key, "/v1/keys")).json()) as { keys: Key[] }).keys;
  const keys = await list(secret.key);
  expect(keys).toMatchObject([
    { type: "public", name: "Storefront", key: first.key },
    { type: "secret", name: "Server" },
  ]);
  expect(JSON.stringify(keys), "only the first answer has the secret key").not.toContain(
    secret.key,
  );

  // Each store sees only its own data.
  expect((await first.search({ q: "cup" })).products[0]?.title).toBe("Red cup");
  expect((await second.search({ q: "cup" })).products[0]?.title).toBe("Blue cup");
  const theirs = await second.createKey("public");
  const remove = (key: string, id: string) => withKey(key, `/v1/keys/${id}`, { method: "DELETE" });
  expect((await remove(secret.key, theirs.id)).status).toBe(404);
  expect((await remove(secret.key, "not-an-id")).status).toBe(404);

  // A public key is in the source of a page, so all people have it.
  const body = JSON.stringify({ type: "secret", name: "Attack" });
  expect((await withKey(first.key, "/v1/keys", { method: "POST", body })).status).toBe(403);
  expect((await withKey(first.key, "/v1/keys")).status).toBe(403);
  expect((await remove(first.key, secret.id)).status).toBe(403);

  // An address goes to logs and to the history of a browser.
  const inAddress = await first.read({ key: secret.key });
  expect(inAddress.status).toBe(401);
  expect((await inAddress.json()) as object).toEqual({ error: expect.stringContaining("header") });
  for (const wrong of ["", "pk_wrong", "x"]) {
    const response = await first.read({ key: wrong });
    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  }
  expect((await fetch(`${server.url}/v1/keys`)).status).toBe(401);
  const wrongKey = await withKey(secret.key, "/v1/keys", { method: "POST", body: "{}" });
  expect(wrongKey.status).toBe(400);

  const { id } = keys[0] as Key;
  expect((await remove(secret.key, id)).status).toBe(204);
  await expect
    .poll(async () => (await first.read()).status, { timeout: LIMIT_MS, interval: 200 })
    .toBe(401);
  expect((await second.read()).status).toBe(200);
  expect(server.log).not.toContain(secret.key);
});

it("makes no key for a deleted key that sent only a part of its request", {
  timeout: TEST_MS,
}, async () => {
  const shop = await installShop([{ id: 1, title: "Tea" }]);
  const secret = await shop.createKey("secret", "Stolen");
  const body = JSON.stringify({ type: "secret", name: "Attack" });
  const { hostname, port } = new URL(server.url);
  const socket = connect(Number(port), hostname);
  let answer = "";
  socket.on("data", (data) => {
    answer += data;
  });
  await once(socket, "connect");
  const head = [
    "POST /v1/keys HTTP/1.1",
    `Host: ${hostname}`,
    `Authorization: Bearer ${secret.key}`,
    "Content-Type: application/json",
    `Content-Length: ${body.length}`,
    "Connection: close",
  ];
  socket.write(`${head.join("\r\n")}\r\n\r\n${body.slice(0, 5)}`);
  await sleep(1000);
  const path = `/v1/keys/${secret.id}`;
  expect((await server.asMerchant(shop.domain, path, { method: "DELETE" })).status).toBe(204);
  const end = once(socket, "close");
  socket.write(body.slice(5));
  await end;
  expect(answer).toMatch(/^HTTP\/1\.1 401 /);
  const { keys } = (await (await server.asMerchant(shop.domain, "/v1/keys")).json()) as {
    keys: Key[];
  };
  expect(keys.map(({ name }) => name)).toEqual(["Storefront"]);
});

it("limits the requests of each key", { timeout: TEST_MS }, async () => {
  const busy = await installShop([{ id: 1, title: "Tea" }]);
  const quiet = await installShop([{ id: 1, title: "Tea" }]);
  await sleep(3000);
  const responses: Response[] = [];
  const start = performance.now();
  // Not all at the same moment, because macOS resets new connections when more than 128 wait.
  // A wrong page counts too, and needs no search. A slow computer thus sends them fast enough.
  for (let wave = 0; wave < 10; wave++) {
    const requests = Array.from({ length: 100 }, () => busy.read({ q: "tea", page: "x" }));
    responses.push(...(await Promise.all(requests)));
  }
  const seconds = (performance.now() - start) / 1000;
  const refused = responses.filter(({ status }) => status === 429);
  expect(new Set(responses.map(({ status }) => status))).toEqual(new Set([400, 429]));
  expect(refused.length).toBeGreaterThan(0);
  // 200 at once, and 100 each second. A slow computer thus refuses only some of them.
  expect(responses.length - refused.length).toBeLessThanOrEqual(200 + 100 * seconds);
  const wait = Number(refused[0]?.headers.get("retry-after"));
  expect(wait).toBeGreaterThan(0);
  expect((await quiet.read({ q: "tea" })).status).toBe(200);
  await sleep(wait * 1000 + 1000);
  expect((await busy.read({ q: "tea" })).status).toBe(200);
});

it("stays ready when one index has no place", { timeout: TEST_MS }, async () => {
  const { read } = await installShop([{ id: 1, title: "Lamp" }]);
  const ready = async () => (await fetch(`${server.url}/readyz`)).status;
  expect(await ready()).toBe(200);
  await fetch(`${engine.url}/no-place?wait_for_active_shards=0`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ settings: { "index.routing.allocation.require._name": "nothing" } }),
  });
  const health = (await (await fetch(`${engine.url}/_cluster/health`)).json()) as {
    status: string;
  };
  expect(health.status).toBe("red");
  expect(await ready()).toBe(200);
  expect((await read({ q: "lamp" })).status).toBe(200);
});

it("describes each endpoint", async () => {
  const { paths } = (await (await fetch(`${server.url}/openapi.json`)).json()) as {
    paths: Record<
      string,
      Record<string, { summary?: string; responses: object; security?: object[] }>
    >;
  };
  const routes = {
    "/v1/search": { get: ["200", "400", "401", "429"] },
    "/v1/keys": { get: ["200", "401", "403"], post: ["201", "400", "401", "403"] },
    "/v1/keys/{id}": { delete: ["204", "401", "403", "404"] },
  };
  for (const [path, methods] of Object.entries(routes)) {
    for (const [method, statuses] of Object.entries(methods)) {
      const route = paths[path]?.[method];
      expect(route, `${method} ${path}`).toMatchObject({ summary: expect.any(String) });
      expect(route?.security?.length).toBeGreaterThan(0);
      expect(Object.keys(route?.responses ?? {})).toEqual(expect.arrayContaining(statuses));
    }
  }
});
