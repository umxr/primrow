import { createHmac, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createCatalog, migrate, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  type FalseShop,
  type FalseShopify,
  startFalseShopify,
} from "../../../tests/acceptance/shopify-server.ts";
import { gid, type TestStore } from "../../../tests/acceptance/shopify-store.ts";
import { createShopify, migrations, readShopStates } from "./index.ts";

const app = { clientId: "app", secret: "secret" };
const encryptionKey = randomBytes(32);
let database: TestDatabase;
let shopify: FalseShopify;
let pool: Pool;
let log = "";
/** The shops for which Shopify gives an error when the server reads the settings. */
const withoutSettings = new Set<string>();
const stops: (() => Promise<void>)[] = [];

/** Each server process has its own connections. */
function startServer() {
  const pool = new Pool({ connectionString: database.url });
  pool.on("error", () => {});
  const server = createShopify({
    pool,
    webhookPool: pool,
    apps: [app],
    encryptionKey,
    log: () => {},
  });
  const controller = new AbortController();
  const running = server.runJobs({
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
    if (withoutSettings.has(hostname) && String(init.body).includes("shopLocales")) {
      return Promise.resolve(new Response("", { status: 500 }));
    }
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
  const claims = {
    iss: `${dest}/admin`,
    dest,
    aud: app.clientId,
    sub: "1",
    nbf: now,
    exp: now + 60,
  };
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

const operationsAfter = (shop: FalseShop, count: number) =>
  vi.waitUntil(() => shop.operations.length > count, { timeout: 10_000, interval: 20 });

/** As many webhooks for these products. */
const markProducts = (domain: string, ids: number[]) =>
  pool.query(
    `insert into shopify_change (shop, item_id) select $1, unnest($2::text[])
     on conflict (shop, item_id) do update
       set revision = default, marked_at = default, due_at = default, attempts = default`,
    [domain, ids.map((id) => gid("Product", id))],
  );

const waitingChanges = async (domain: string) =>
  (await pool.query("select from shopify_change where shop = $1 and due_at is not null", [domain]))
    .rowCount;

it("counts an item that changed during the import as imported, and not as a problem", async () => {
  const products = [1, 2, 3].map((id) => ({ id, title: "Old" }));
  const { domain, shop } = addShop(newStore({ products }));
  shop.isHeld = true;
  await openApp(domain);
  await operationsAfter(shop, 0);
  // The file has the old products. Now the first one changes, and the others go.
  shop.store = newStore({ products: [{ id: 1, title: "New" }] });
  await markProducts(domain, [1, 2, 3]);
  await vi.waitUntil(async () => (await waitingChanges(domain)) === 0, { timeout: 10_000 });
  shop.isHeld = false;
  expect(await waitForEnd(domain)).toMatchObject({
    state: "done",
    products: { imported: 3, skipped: 0 },
  });
  const catalog = await catalogOf(domain);
  expect(await catalog.listProductIds()).toEqual([gid("Product", 1)]);
  expect(await catalog.readProductsForMerchant([gid("Product", 1)])).toMatchObject([
    { title: { en: "New" } },
  ]);
}, 30_000);

it("reads all changes from before its start, and counts as a comparison", async () => {
  const { domain, shop } = addShop(newStore({ products: [{ id: 1, title: "Good" }] }));
  await openApp(domain);
  await waitForEnd(domain);
  // The server stopped to try the first product. The second one gets webhooks all the time. The turn of
  // the collection came during the import, and the server stopped to try it too.
  await pool.query(
    `insert into shopify_change (shop, item_id, unread_since, marked_at, due_at, attempts) values
       ($1, $2, now() - interval '3 hours', now() - interval '3 hours', null, 12),
       ($1, $3, now() - interval '3 hours', now() + interval '1 hour', now() + interval '1 day', 0),
       ($1, $4, now() + interval '1 hour', now() - interval '3 hours', null, 12)`,
    [domain, gid("Product", 8), gid("Product", 9), gid("Collection", 8)],
  );
  await pool.query(
    `update shopify_import set next_import_at = now(), compared_at = now() - interval '5 hours'
     where shop = $1`,
    [domain],
  );
  await operationsAfter(shop, 2);
  await waitForEnd(domain);
  const states = [...(await readShopStates(pool)).values()];
  const state = states.find((each) => each.domain === domain);
  expect(state?.oldestChange).toBeLessThan(60);
  expect(state?.lastComparison).toBeLessThan(60);
  const { rows } = await pool.query(
    "select item_id as id from shopify_change where shop = $1 and unread_since is not null",
    [domain],
  );
  expect(rows, "only the change from after the start").toEqual([{ id: gid("Product", 9) }]);
}, 30_000);

it("starts one import when more than 1000 changes wait, and forgets those changes", async () => {
  const ids = Array.from({ length: 1500 }, (_, index) => index + 1);
  const { domain, shop } = addShop(newStore({ products: ids.map((id) => ({ id, title: "Old" })) }));
  await openApp(domain);
  await waitForEnd(domain);
  // Without this time, the servers read all changes before they can count them.
  shop.latency = 300;
  await markProducts(domain, ids.slice(0, 900));
  await sleep(1500);
  expect(shop.operations, "900 changes do not need an import").toHaveLength(2);

  shop.store = newStore({ products: ids.map((id) => ({ id, title: "New" })) });
  await markProducts(domain, ids);
  await operationsAfter(shop, 2);
  await waitForEnd(domain);
  await vi.waitUntil(async () => (await waitingChanges(domain)) === 0, { timeout: 10_000 });
  await sleep(1000);
  expect(shop.operations).toHaveLength(4);
  const titles = (await (await catalogOf(domain)).readProductsAfter("")).map(
    ({ product }) => product?.title.en,
  );
  expect(new Set(titles)).toEqual(new Set(["New"]));
}, 40_000);

it("does not start an import again and again when each one fails", async () => {
  const { domain, shop } = addShop(newStore({ products: [{ id: 1, title: "Good" }] }));
  await openApp(domain);
  await waitForEnd(domain);
  shop.hasBulkAccess = false;
  shop.latency = 300;
  const run = async () =>
    (await pool.query("select run_id from shopify_import where shop = $1", [domain])).rows[0]
      .run_id;
  const first = await run();
  await markProducts(
    domain,
    Array.from({ length: 1500 }, (_, index) => index + 1),
  );
  await vi.waitUntil(async () => (await run()) !== first, { timeout: 10_000 });
  expect(await waitForEnd(domain)).toMatchObject({ reason: "bulk_access_denied" });
  await sleep(1500);
  expect(await waitingChanges(domain)).toBeGreaterThan(1000);
  // A new import with this latency is active for longer than the wait.
  expect(await server.readImport({ clientId: app.clientId, shop: domain })).toMatchObject({
    state: "failed",
  });

  // The import of the next day starts in all cases.
  shop.hasBulkAccess = true;
  await pool.query("update shopify_import set next_import_at = now() where shop = $1", [domain]);
  await vi.waitUntil(async () => (await waitForEnd(domain))?.state === "done", {
    timeout: 20_000,
  });
}, 40_000);

it("finds new settings directly after an import, also when they changed during the import", async () => {
  const products = [{ id: 1, title: "Lamp", variants: [{ value: "Red", price: 10 }] }];
  const { domain, shop } = addShop(newStore({ products }));
  shop.isHeld = true;
  await openApp(domain);
  await operationsAfter(shop, 0);
  // The import already read the markets and the prices.
  shop.store = {
    ...shop.store,
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 3 }],
  };
  shop.isHeld = false;
  const catalog = await catalogOf(domain);
  const readPrice = async () => {
    const [first] = await catalog.readProductsAfter("");
    return Number(first?.product?.variants[0]?.prices[gid("Market", 1)]?.amount);
  };
  await vi.waitUntil(async () => (await readPrice()) === 10, { timeout: 10_000, interval: 20 });
  await vi.waitUntil(async () => (await readPrice()) === 30, { timeout: 20_000 });
}, 40_000);

it("starts no second import directly after a usual one", async () => {
  const { domain, shop } = addShop(newStore({ products: [{ id: 1, title: "Good" }] }));
  await openApp(domain);
  expect(await waitForEnd(domain)).toMatchObject({ state: "done" });
  // The first comparison of the prices always starts an import, so it must not come immediately.
  await sleep(3000);
  expect(shop.operations).toHaveLength(2);
}, 30_000);

it("completes an import when Shopify does not give the settings at its end", async () => {
  const { domain, shop } = addShop(newStore({ products: [{ id: 1, title: "Good" }] }));
  shop.isHeld = true;
  await openApp(domain);
  await operationsAfter(shop, 0);
  // The import already read the settings of its start.
  withoutSettings.add(domain);
  shop.isHeld = false;
  expect(await waitForEnd(domain)).toMatchObject({ state: "done", products: { imported: 1 } });
  expect(await (await catalogOf(domain)).listProductIds()).toEqual([gid("Product", 1)]);
}, 30_000);

it("starts no import when Shopify gives the same settings in a different order", async () => {
  const definition = { type: "single_line_text_field", isPublic: true };
  const { domain, shop } = addShop(
    newStore({
      products: [{ id: 1, title: "Good" }],
      locales: ["en", "de", "fr"].map((locale) => ({ locale, published: true })),
      markets: [
        { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
        { id: 2, countries: ["DE"], currency: "EUR", rate: 2 },
      ],
      definitions: ["custom.fabric", "custom.care"].map((key) => ({ ...definition, key })),
      backupRegion: "GB",
    }),
  );
  await openApp(domain);
  await waitForEnd(domain);
  const compare = () =>
    pool.query("update shopify_import set next_comparison_at = now() where shop = $1", [domain]);
  // The first comparison of the prices starts an import.
  await compare();
  await operationsAfter(shop, 2);
  await waitForEnd(domain);
  const { length } = shop.operations;
  const { locales, markets, definitions } = shop.store;
  const [first, ...others] = locales;
  shop.store = {
    ...shop.store,
    locales: [...(first ? [first] : []), ...others.toReversed()],
    markets: markets.toReversed(),
    definitions: definitions.toReversed(),
  };
  await compare();
  await sleep(1500);
  expect(shop.operations).toHaveLength(length);
}, 30_000);

it("tries again after one hour when an import with new settings fails", async () => {
  const { domain, shop } = addShop(newStore({ products: [{ id: 1, title: "Good" }] }));
  await openApp(domain);
  await waitForEnd(domain);
  // The comparison finds the new rate only one time, because the failed import saves the settings.
  shop.store = {
    ...shop.store,
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 3 }],
  };
  shop.hasBulkAccess = false;
  await pool.query("update shopify_import set next_comparison_at = now() where shop = $1", [
    domain,
  ]);
  await vi.waitUntil(async () => (await waitForEnd(domain))?.state === "failed", {
    timeout: 10_000,
  });
  const { rows } = await pool.query(
    `select next_import_at between now() + interval '50 minutes' and now() + interval '1 hour'
       as "isSoon" from shopify_import where shop = $1`,
    [domain],
  );
  expect(rows).toEqual([{ isSoon: true }]);
}, 30_000);
