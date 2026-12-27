import { createHmac, randomBytes } from "node:crypto";
import { createCatalog, migrate, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  type FalseShop,
  type FalseShopify,
  startFalseShopify,
} from "../../../tests/acceptance/shopify-server.ts";
import {
  gid,
  listMembers,
  type TestCollection,
  type TestProduct,
} from "../../../tests/acceptance/shopify-store.ts";
import { markChange } from "./changes.ts";
import { createShopify, migrations, type Shopify } from "./index.ts";

const app = { clientId: "app", secret: "secret" };
const SORT_ORDERS = [
  "MANUAL",
  "MOST_RELEVANT",
  "BEST_SELLING",
  "ALPHA_ASC",
  "ALPHA_DESC",
  "PRICE_ASC",
  "PRICE_DESC",
  "CREATED",
  "CREATED_DESC",
];
let database: TestDatabase;
let shopify: FalseShopify;
let pool: Pool;
let server: Shopify;
let log = "";
const controller = new AbortController();
let running: Promise<void>;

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
  server = createShopify({
    pool,
    webhookPool: pool,
    apps: [app],
    encryptionKey: randomBytes(32),
  });
  running = server.runJobs({
    signal: controller.signal,
    log: (message) => {
      log += `${message}\n`;
    },
  });
}, 120_000);

afterAll(async () => {
  controller.abort();
  await running;
  vi.unstubAllGlobals();
  await pool?.end();
  await shopify?.close();
  await database?.stop();
});

const waitUntil = (isTrue: () => boolean | Promise<boolean>) =>
  vi.waitUntil(isTrue, { timeout: 15_000, interval: 30 });
const toIds = (numbers: number[]) => numbers.map((id) => gid("Product", id));

/** The titles, the prices and the IDs have a different order. */
const product = (id: number, price = (id * 7) % 11): TestProduct => ({
  id,
  title: `Lamp ${"hdbgface"[id % 8]}${id}`,
  variants: [{ value: "Default Title", price }],
});

let shopCount = 0;
/** Installs the app on a new shop, and gives the tools to look at both sides and to change Shopify. */
async function installShop(products: TestProduct[], collections: TestCollection[]) {
  const domain = `order-${++shopCount}.myshopify.com`;
  const shop: FalseShop = shopify.addShop(domain, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products,
    collections,
  });
  const now = Math.floor(Date.now() / 1000);
  const dest = `https://${domain}`;
  const claims = { iss: `${dest}/admin`, dest, aud: app.clientId, sub: "1", nbf: now };
  const content = [{ alg: "HS256" }, { ...claims, exp: now + 60 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  const signature = createHmac("sha256", app.secret).update(content).digest("base64url");
  const installation = await server.openApp(`${content}.${signature}`);
  const isImported = async () => (await server.readImport(installation))?.state === "done";
  await waitUntil(isImported);
  const { rows } = await pool.query<{ store_id: StoreId }>(
    "select store_id from shopify_shop where domain = $1",
    [domain],
  );
  const catalog = createCatalog(pool).forStore(rows[0]?.store_id as StoreId);
  const find = (id: number) => shop.store.collections.find((each) => each.id === id);
  const context = { locale: "en", market: gid("Market", 1) };

  return {
    shop,
    /** The IDs of the products as the page of the collection in the shop shows them. */
    shown(id: number) {
      const collection = find(id);
      return collection ? toIds(listMembers(shop.store, collection).map((each) => each.id)) : [];
    },
    sortOrderOf: (id: number) => find(id)?.sortOrder ?? "MANUAL",
    /** The IDs of the products in the catalog of Primrow, which must have the order of the merchant. */
    inCatalog: async (id: number) =>
      (await catalog.readCollectionForShopper(gid("Collection", id), context))?.productIds ?? [],
    order: (id: number, productIds: string[]) =>
      server.orderCollection(installation, gid("Collection", id), productIds),
    /** The merchant turned our order on, and the server did not write it yet. */
    want: (id: number) =>
      pool.query("insert into shopify_collection_order (shop, collection_id) values ($1, $2)", [
        domain,
        gid("Collection", id),
      ]),
    async restore(id: number) {
      await pool.query(
        "update shopify_collection_order set is_wanted = false where shop = $1 and collection_id = $2",
        [domain, gid("Collection", id)],
      );
      return server.restoreCollection(installation, gid("Collection", id));
    },
    /** The number of the collections whose order Primrow must give back. */
    async countSaved() {
      const { rowCount } = await pool.query(
        "select from shopify_collection_order where shop = $1",
        [domain],
      );
      return rowCount;
    },
    /** Changes a collection on Shopify without a webhook. */
    change(id: number, changes: Partial<TestCollection>) {
      const { store } = shop;
      const change = (each: TestCollection) => (each.id === id ? { ...each, ...changes } : each);
      shop.store = { ...store, collections: store.collections.map(change) };
    },
    /** Sends a webhook for the collection, and waits until the server read it again. */
    async follow(id: number, topic = "collections/update") {
      await markChange(pool, {
        topic,
        clientId: app.clientId,
        shop: domain,
        shopId: undefined,
        triggeredAt: new Date(),
        payload: { id },
      });
      await waitUntil(async () => {
        const { rowCount } = await pool.query(
          "select from shopify_change where shop = $1 and due_at is not null",
          [domain],
        );
        return rowCount === 0;
      });
    },
    async importAgain() {
      const { length } = shop.operations;
      await pool.query("update shopify_import set next_import_at = now() where shop = $1", [
        domain,
      ]);
      await waitUntil(async () => shop.operations.length >= length + 2 && (await isImported()));
    },
  };
}

it("changes the order on Shopify, and the catalog keeps the order of the merchant", async () => {
  const numbers = Array.from({ length: 9 }, (_, index) => index + 1);
  const merchant = await installShop(
    numbers.map((id) => product(id)),
    SORT_ORDERS.map((sortOrder, id) => ({
      id: id + 1,
      title: sortOrder,
      sortOrder,
      productIds: [4, 8, 1, 9, 2, 7, 3, 6, 5],
    })),
  );
  const before = numbers.map(merchant.shown);
  expect(await Promise.all(numbers.map(merchant.inCatalog))).toEqual(before);

  const ours = toIds([5, 1, 9, 3, 2, 8, 4, 7, 6]);
  for (const id of numbers) expect(await merchant.order(id, ours)).toBe(true);
  expect(numbers.map(merchant.shown)).toEqual(numbers.map(() => ours));

  await Promise.all(numbers.map((id) => merchant.follow(id)));
  expect(await Promise.all(numbers.map(merchant.inCatalog)), "after a webhook").toEqual(before);
  await merchant.importAgain();
  expect(await Promise.all(numbers.map(merchant.inCatalog)), "after an import").toEqual(before);

  for (const id of numbers) expect(await merchant.restore(id)).toBe(true);
  expect(numbers.map(merchant.shown), "after the end").toEqual(before);
  expect(numbers.map(merchant.sortOrderOf)).toEqual(SORT_ORDERS);
  expect(await merchant.countSaved()).toBe(0);
  expect(shopify.mistakes).toEqual([]);
}, 60_000);

it("follows the changes of the merchant while Primrow gives the order", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30), product(4, 40), product(5, 25)],
    [
      { id: 1, title: "By price", sortOrder: "PRICE_DESC", productIds: [1, 2, 3, 4] },
      { id: 2, title: "By hand", productIds: [3, 1, 4, 2] },
    ],
  );
  const ours = toIds([2, 4, 1, 3]);
  await merchant.order(1, ours);
  await merchant.order(2, ours);

  // Shopify puts a new member at the end of a manual order.
  for (const id of [1, 2]) {
    merchant.change(id, { productIds: [2, 1, 3, 5] });
    await merchant.follow(id);
  }
  expect(await merchant.inCatalog(1)).toEqual(toIds([3, 5, 2, 1]));
  expect(await merchant.inCatalog(2)).toEqual(toIds([3, 1, 2, 5]));

  // The place of a new member stays, also when we then move it on Shopify.
  await merchant.order(2, toIds([5, 2, 1, 3]));
  await merchant.importAgain();
  expect(await merchant.inCatalog(1)).toEqual(toIds([3, 5, 2, 1]));
  expect(await merchant.inCatalog(2)).toEqual(toIds([3, 1, 2, 5]));
  await merchant.restore(2);
  expect(merchant.shown(2)).toEqual(toIds([3, 1, 2, 5]));
}, 60_000);

it("completes an import when the members change after Shopify wrote its file", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [{ id: 1, title: "Lamps", sortOrder: "PRICE_ASC", productIds: [2, 1] }],
  );
  await merchant.order(1, toIds([2, 1]));
  merchant.shop.isHeld = true;
  const { length } = merchant.shop.operations;
  const importing = merchant.importAgain();
  await waitUntil(() => merchant.shop.operations.length === length + 1);
  // Each operation has its data from its start. The second one is for the collections.
  merchant.shop.isHeld = false;
  await waitUntil(() => merchant.shop.operations.length === length + 2);
  merchant.change(1, { productIds: [2, 1, 3] });
  await importing;
  expect(await merchant.inCatalog(1)).toEqual(toIds([1, 2, 3]));
}, 60_000);

it("uses a sort order that the merchant selects later", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [1, 2, 3].map((id) => ({ id, title: "Lamps", productIds: [2, 3, 1] })),
  );
  const ours = toIds([3, 1, 2]);
  for (const id of [1, 2, 3]) {
    await merchant.order(id, ours);
    merchant.change(id, { sortOrder: "PRICE_ASC" });
  }
  // After the webhook, before the webhook, and at the end.
  await merchant.follow(1);
  expect(await merchant.inCatalog(1)).toEqual(toIds([1, 2, 3]));
  for (const id of [1, 2]) {
    await merchant.order(id, ours);
    expect(merchant.shown(id)).toEqual(ours);
    await merchant.follow(id);
    expect(await merchant.inCatalog(id)).toEqual(toIds([1, 2, 3]));
  }
  for (const id of [1, 2, 3]) {
    await merchant.restore(id);
    expect(merchant.sortOrderOf(id)).toBe("PRICE_ASC");
  }
}, 60_000);

it("saves the order of the merchant at the first write, and not before", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [
      { id: 1, title: "By price", sortOrder: "PRICE_DESC", productIds: [1, 2, 3] },
      { id: 2, title: "By hand", productIds: [2, 3, 1] },
    ],
  );
  const before = [toIds([3, 2, 1]), toIds([2, 3, 1])];
  for (const id of [1, 2]) {
    await merchant.want(id);
    await merchant.follow(id);
    // The merchant turns it off before the first write.
    expect(await merchant.restore(id)).toBe(true);
  }
  expect(await merchant.countSaved()).toBe(0);
  expect([1, 2].map(merchant.shown)).toEqual(before);
  expect([1, 2].map(merchant.sortOrderOf)).toEqual(["PRICE_DESC", "MANUAL"]);

  for (const id of [1, 2]) {
    await merchant.want(id);
    await merchant.order(id, toIds([1, 3, 2]));
    expect(merchant.shown(id)).toEqual(toIds([1, 3, 2]));
    await merchant.restore(id);
  }
  expect([1, 2].map(merchant.shown)).toEqual(before);
  expect([1, 2].map(merchant.sortOrderOf)).toEqual(["PRICE_DESC", "MANUAL"]);
  expect(shopify.mistakes).toEqual([]);
}, 60_000);

it("writes a large collection in parts, and only the difference", async () => {
  const numbers = Array.from({ length: 600 }, (_, index) => index + 1);
  const merchant = await installShop(
    numbers.map((id) => product(id)),
    [{ id: 1, title: "All", sortOrder: "CREATED", productIds: numbers }],
  );
  const ours = toIds(numbers.toReversed());
  await merchant.order(1, ours);
  expect(merchant.shown(1)).toEqual(ours);
  expect(merchant.shop.reorders).toEqual([250, 250, 99]);

  await merchant.order(1, ours);
  expect(merchant.shop.reorders, "no write for the same order").toHaveLength(3);
  const next = [ours[599] as string, ...ours.slice(0, 599)];
  await merchant.order(1, next);
  expect(merchant.shown(1)).toEqual(next);
  expect(merchant.shop.reorders.slice(3)).toEqual([1]);
}, 60_000);

it("corrects the order when the members change during the write", async () => {
  const numbers = Array.from({ length: 400 }, (_, index) => index + 1);
  const merchant = await installShop(
    numbers.map((id) => product(id)),
    [{ id: 1, title: "All", productIds: numbers.slice(0, 398) }],
  );
  const writing = merchant.order(1, toIds(numbers.toReversed()));
  await waitUntil(() => merchant.shop.reorders.length === 1);
  const { productIds = [] } = merchant.shop.store.collections[0] ?? {};
  merchant.change(1, { productIds: [400, 399, ...productIds.filter((id) => id !== 200)] });
  await writing;
  expect(merchant.shown(1)).toEqual(toIds(numbers.toReversed().filter((id) => id !== 200)));
}, 60_000);

it("lets only one process write a collection at a time", async () => {
  const merchant = await installShop(
    [product(1), product(2)],
    [{ id: 1, title: "All", productIds: [1, 2] }],
  );
  const results = await Promise.all([
    merchant.order(1, toIds([2, 1])),
    merchant.order(1, toIds([2, 1])),
  ]);
  expect(results.toSorted()).toEqual([false, true]);
  expect(await merchant.restore(1)).toBe(true);
  expect(merchant.shown(1)).toEqual(toIds([1, 2]));
}, 60_000);

it("changes nothing without the permission, and nothing for a collection that is gone", async () => {
  const merchant = await installShop(
    [product(1), product(2)],
    [{ id: 1, title: "All", sortOrder: "CREATED", productIds: [1, 2] }],
  );
  merchant.shop.canWrite = false;
  await expect(merchant.order(1, toIds([2, 1]))).rejects.toThrow("ACCESS_DENIED");
  expect(merchant.sortOrderOf(1)).toBe("CREATED");
  expect(await merchant.countSaved(), "saved before the first change").toBe(1);
  await merchant.restore(1);

  merchant.shop.canWrite = true;
  await merchant.order(1, toIds([2, 1]));
  expect(await merchant.restore(9), "Primrow never changed it").toBe(true);
  merchant.shop.store = { ...merchant.shop.store, collections: [] };
  await merchant.follow(1, "collections/delete");
  expect(await merchant.countSaved(), "no order stays behind").toBe(0);
  expect(await merchant.order(1, toIds([1, 2]))).toBe(true);
  expect(await merchant.restore(1)).toBe(true);
  expect(log).not.toContain("does not get the change");
}, 60_000);
