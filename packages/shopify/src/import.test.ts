import { createHmac, randomBytes } from "node:crypto";
import { createCatalog, migrate, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { type FalseShopify, startFalseShopify } from "../../../tests/acceptance/shopify-server.ts";
import { gid, type TestStore } from "../../../tests/acceptance/shopify-store.ts";
import { createShopify, migrations } from "./index.ts";

const app = { clientId: "app", secret: "secret" };
const encryptionKey = randomBytes(32);
let database: TestDatabase;
let shopify: FalseShopify;
let pool: Pool;
let log = "";
const stops: (() => Promise<void>)[] = [];

/** Each server process has its own connections. */
function startServer() {
  const pool = new Pool({ connectionString: database.url });
  pool.on("error", () => {});
  const server = createShopify({ pool, apps: [app], encryptionKey });
  const controller = new AbortController();
  const running = server.runImports({
    signal: controller.signal,
    log: (message) => {
      log += `${message}\n`;
    },
  });
  stops.push(async () => {
    controller.abort();
    await running;
    await pool.end();
  });
  return server;
}
let server: ReturnType<typeof startServer>;

beforeAll(async () => {
  [database, shopify] = await Promise.all([startPostgres(), startFalseShopify()]);
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const { hostname, pathname } = new URL(url);
    if (!hostname.endsWith(".myshopify.com")) return realFetch(url, init);
    const headers = new Headers(init.headers);
    headers.set("x-test-shop", hostname);
    return realFetch(shopify.url + pathname, { ...init, headers });
  });
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  await migrate(pool, migrations);
  server = startServer();
  startServer();
}, 120_000);

afterAll(async () => {
  await Promise.all(stops.map((stop) => stop()));
  vi.unstubAllGlobals();
  await pool?.end();
  await shopify?.close();
  await database?.stop();
});

const newStore = (changes: Partial<TestStore>): TestStore => ({
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [],
  collections: [],
  ...changes,
});

/** PostgreSQL refuses a negative price. */
const badProduct = (id: number) => ({ id, title: "Bad", variants: [{ value: "Red", price: -1 }] });

let shopCount = 0;
function addShop(store: TestStore) {
  const domain = `shop-${++shopCount}.myshopify.com`;
  return { domain, shop: shopify.addShop(domain, store) };
}

function openApp(shop: string) {
  const now = Math.floor(Date.now() / 1000);
  const dest = `https://${shop}`;
  const claims = { iss: `${dest}/admin`, dest, aud: app.clientId, nbf: now, exp: now + 60 };
  const content = [{ alg: "HS256" }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  const signature = createHmac("sha256", app.secret).update(content).digest("base64url");
  return server.openApp(`${content}.${signature}`);
}

async function catalogOf(domain: string) {
  const { rows } = await pool.query<{ store_id: StoreId }>(
    "select store_id from shopify_shop where domain = $1",
    [domain],
  );
  if (!rows[0]) throw new Error("The shop has no store");
  return createCatalog(pool).forStore(rows[0].store_id);
}

async function waitForEnd(shop: string) {
  const read = () => server.readImport({ clientId: app.clientId, shop });
  await vi.waitUntil(async () => (await read())?.state !== "running", {
    timeout: 20_000,
    interval: 50,
  });
  return read();
}

it("skips only the product that the database refuses", async () => {
  const good = Array.from({ length: 20 }, (_, id) => ({ id: id + 10, title: "Good" }));
  const { domain, shop } = addShop(newStore({ products: [...good, badProduct(1)] }));
  await openApp(domain);
  expect(await waitForEnd(domain)).toMatchObject({
    state: "done",
    products: { imported: 20, skipped: 1 },
  });
  expect(await (await catalogOf(domain)).listProductIds()).not.toContain(gid("Product", 1));
  expect(log).toContain(gid("Product", 1));
  expect(log).not.toContain("Bad");
  expect(shop.operations, "two servers do not do the same work").toHaveLength(2);
}, 30_000);

it("keeps the catalog when the database refuses each product of a new file", async () => {
  const { domain, shop } = addShop(newStore({ products: [{ id: 1, title: "Good" }] }));
  await openApp(domain);
  await waitForEnd(domain);
  shop.store = newStore({ products: [badProduct(1), badProduct(2)] });
  await pool.query("update shopify_installation set tokens = null, access_expires_at = null");
  await openApp(domain);
  expect(await waitForEnd(domain)).toMatchObject({ state: "failed", reason: "unusable_file" });
  expect(await (await catalogOf(domain)).listProductIds()).toEqual([gid("Product", 1)]);
}, 30_000);

it("continues on a different server when the first one loses its connection", async () => {
  const products = Array.from({ length: 2000 }, (_, id) => ({ id, title: "Good" }));
  const { domain, shop } = addShop(newStore({ products }));
  shop.fault = { after: 0.8, type: "silence" };
  await openApp(domain);
  const catalog = await catalogOf(domain);
  await vi.waitUntil(async () => (await catalog.listProductIds()).length > 0, { timeout: 20_000 });
  // The first server waits for the silent download, and does not know that it has no lock now.
  await pool.query(
    "select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and granted",
  );
  expect(await waitForEnd(domain)).toMatchObject({ products: { imported: 2000, skipped: 0 } });
  expect(await catalog.listProductIds()).toHaveLength(2000);
}, 30_000);
