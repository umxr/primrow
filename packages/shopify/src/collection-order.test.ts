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
import { NoAccessError, refusedQuery, ShopifyError } from "./api.ts";
import { markChange } from "./changes.ts";
import { isRefusal, readMerchantOrders, updateMerchantOrder } from "./collection-order.ts";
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
    log: () => {},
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
  /** The merchant turns our order on, and the server does not write it yet. */
  const want = (id: number) =>
    pool.query(
      `insert into shopify_collection_order (shop, collection_id) values ($1, $2)
       on conflict (shop, collection_id) do update set is_wanted = true`,
      [domain, gid("Collection", id)],
    );
  /** The merchant turns our order off, and the server does not give the old one back yet. */
  const refuse = (id: number) =>
    pool.query(
      "update shopify_collection_order set is_wanted = false where shop = $1 and collection_id = $2",
      [domain, gid("Collection", id)],
    );

  return {
    domain,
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
    want,
    refuse,
    /** Writes an order that the merchant possibly does not want now. */
    write: (id: number, productIds: string[]) =>
      server.orderCollection(installation, gid("Collection", id), productIds),
    async order(id: number, productIds: string[]) {
      await want(id);
      return server.orderCollection(installation, gid("Collection", id), productIds);
    },
    end: (id: number) => server.restoreCollection(installation, gid("Collection", id)),
    async restore(id: number) {
      await refuse(id);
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

it.concurrent("changes the order on Shopify, and the catalog keeps the order of the merchant", async () => {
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

it.concurrent("follows the changes of the merchant while Primrow gives the order", async () => {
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

it.concurrent("completes an import when the members change after Shopify wrote its file", async () => {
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
  expect(merchant.shop.operations, "no second try").toHaveLength(length + 2);
  expect(await merchant.inCatalog(1)).toEqual(toIds([1, 2, 3]));
}, 60_000);

it.concurrent("uses a sort order that the merchant selects later", async () => {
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

it.concurrent("saves the order of the merchant at the first write, and not before", async () => {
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

it.concurrent.each(["stopped_at", "paused_at"])(
  "does not start to write an order while the store has %s",
  async (column) => {
    const merchant = await installShop(
      [product(1, 10), product(2, 20)],
      [{ id: 1, title: "By hand", productIds: [2, 1] }],
    );
    const setTime = (value: string) =>
      pool.query(
        `update store set ${column} = ${value} from shopify_shop
       where store_id = store.id and domain = $1`,
        [merchant.domain],
      );
    // The server calculated the order before the stop.
    await merchant.want(1);
    await setTime("now()");
    expect(await merchant.write(1, toIds([1, 2]))).toBe(false);
    expect(merchant.shown(1)).toEqual(toIds([2, 1]));
    await setTime("null");
    expect(await merchant.write(1, toIds([1, 2]))).toBe(true);
    expect(merchant.shown(1)).toEqual(toIds([1, 2]));
  },
  60_000,
);

it.concurrent("does not write an order that the merchant turned off", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [
      { id: 1, title: "By price", sortOrder: "PRICE_DESC", productIds: [1, 2, 3] },
      { id: 2, title: "By hand", productIds: [2, 3, 1] },
    ],
  );
  const before = [toIds([3, 2, 1]), toIds([2, 3, 1])];
  const ours = toIds([1, 3, 2]);
  // The merchant turns it off while the server calculates the order. The row is there, and then not.
  for (const id of [1, 2]) {
    await merchant.order(id, ours);
    await merchant.refuse(id);
    expect(await merchant.write(id, toIds([2, 1, 3]))).toBe(false);
    expect(merchant.shown(id)).toEqual(ours);
    await merchant.end(id);
    expect(await merchant.write(id, ours)).toBe(false);
  }
  expect(await merchant.countSaved()).toBe(0);
  expect([1, 2].map(merchant.shown)).toEqual(before);

  // The merchant turns it on again while the server gives the old order back.
  for (const id of [1, 2]) {
    await merchant.order(id, ours);
    await merchant.end(id);
  }
  expect([1, 2].map(merchant.shown)).toEqual(before);
  expect(await merchant.countSaved()).toBe(2);
  // The old order is back, so this move is a new order of the merchant.
  merchant.change(2, { productIds: [3, 1, 2] });
  for (const id of [1, 2]) {
    expect(await merchant.write(id, toIds([2, 1, 3]))).toBe(true);
    expect(merchant.shown(id)).toEqual(toIds([2, 1, 3]));
    await merchant.restore(id);
  }
  expect([1, 2].map(merchant.shown)).toEqual([before[0], toIds([3, 1, 2])]);
  expect([1, 2].map(merchant.sortOrderOf)).toEqual(["PRICE_DESC", "MANUAL"]);
}, 60_000);

it.concurrent("follows the merchant when Shopify already has the order, and during a restore", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [1, 2].map((id) => ({ id, title: "By hand", productIds: [2, 3, 1] })),
  );
  // Nothing goes to Shopify, so a later move is one of the merchant.
  await merchant.order(1, toIds([2, 3, 1]));
  merchant.change(1, { productIds: [3, 2, 1] });
  await merchant.follow(1);
  expect(await merchant.inCatalog(1)).toEqual(toIds([3, 2, 1]));
  await merchant.restore(1);
  expect(merchant.shown(1)).toEqual(toIds([3, 2, 1]));

  await merchant.order(2, toIds([1, 2, 3]));
  merchant.shop.onCollectionPage = () => {
    merchant.shop.onCollectionPage = undefined;
    merchant.change(2, { sortOrder: "PRICE_DESC" });
  };
  await merchant.restore(2);
  expect(merchant.sortOrderOf(2)).toBe("PRICE_DESC");
  expect(merchant.shop.reorders).toHaveLength(1);
}, 60_000);

it.concurrent("keeps the order of the merchant when a write moves the products during a read", async () => {
  const numbers = Array.from({ length: 600 }, (_, index) => index + 1);
  const theirs = numbers.toReversed();
  const merchant = await installShop(
    numbers.map((id) => product(id)),
    [{ id: 1, title: "All", productIds: theirs }],
  );
  await merchant.order(1, toIds(numbers));
  // Products of the last page go to the first one, which the server already has.
  merchant.shop.onCollectionPage = () => {
    merchant.shop.onCollectionPage = undefined;
    merchant.change(1, { productIds: [...numbers.slice(500), ...numbers.slice(0, 500)] });
  };
  await merchant.follow(1);
  expect(merchant.shop.onCollectionPage).toBeUndefined();
  expect(await merchant.inCatalog(1)).toEqual(toIds(theirs));
  await merchant.follow(1);
  expect(await merchant.inCatalog(1)).toEqual(toIds(theirs));
  await merchant.restore(1);
  expect(merchant.shown(1)).toEqual(toIds(theirs));
}, 60_000);

it.concurrent("keeps each new product at the place that it got first", async () => {
  const merchant = await installShop(
    [1, 2, 3, 4, 5, 6].map((id) => product(id)),
    [{ id: 1, title: "All", productIds: [4, 1] }],
  );
  await merchant.order(1, toIds([1, 4]));
  merchant.change(1, { productIds: [1, 4, 6] });
  await merchant.follow(1);
  merchant.change(1, { productIds: [1, 4, 6, 5] });
  await merchant.importAgain();
  merchant.change(1, { productIds: [1, 4, 6, 5, 3] });
  await merchant.importAgain();
  expect(await merchant.inCatalog(1)).toEqual(toIds([4, 1, 6, 5, 3]));
  await merchant.restore(1);
  expect(merchant.shown(1)).toEqual(toIds([4, 1, 6, 5, 3]));
}, 60_000);

it.concurrent("does not take the order for its own before Shopify accepts a change", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30), product(4, 40)],
    [
      { id: 1, title: "By hand", productIds: [1, 2, 3, 4] },
      { id: 2, title: "By price", sortOrder: "PRICE_DESC", productIds: [1, 2, 3, 4] },
      { id: 3, title: "Also by hand", productIds: [1, 2, 3, 4] },
    ],
  );
  const ours = toIds([4, 1, 2, 3]);
  merchant.shop.canWrite = false;
  for (const id of [1, 2, 3]) {
    await expect(merchant.order(id, ours)).rejects.toThrow("ACCESS_DENIED");
  }
  // The merchant then moves the products of each collection by hand.
  for (const id of [1, 2, 3]) {
    merchant.change(id, { sortOrder: "MANUAL", productIds: [3, 1, 4, 2] });
  }
  await merchant.follow(1);
  await merchant.importAgain();
  for (const id of [1, 2, 3]) {
    expect(await merchant.inCatalog(id)).toEqual(toIds([3, 1, 4, 2]));
  }
  merchant.shop.canWrite = true;
  await merchant.restore(3);
  expect(merchant.shown(3)).toEqual(toIds([3, 1, 4, 2]));
  for (const id of [1, 2]) {
    await merchant.order(id, ours);
    expect(merchant.shown(id)).toEqual(ours);
    await merchant.follow(id);
    expect(await merchant.inCatalog(id)).toEqual(toIds([3, 1, 4, 2]));
    await merchant.restore(id);
    expect(merchant.shown(id)).toEqual(toIds([3, 1, 4, 2]));
    expect(merchant.sortOrderOf(id)).toBe("MANUAL");
  }
}, 60_000);

it.concurrent("knows its own change when the answer of Shopify is lost", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30), product(4, 40)],
    [1, 2, 3, 4].map((id) => ({
      id,
      title: "All",
      productIds: [1, 2, 3, 4],
      ...(id > 2 && { sortOrder: "PRICE_DESC" }),
    })),
  );
  const before = [1, 2, 3, 4].map(merchant.shown);
  for (const id of [1, 2, 3, 4]) {
    merchant.shop.lostAnswers = 1;
    await expect(merchant.order(id, toIds([4, 1, 3, 2]))).rejects.toThrow();
    expect(merchant.shop.lostAnswers).toBe(0);
  }
  await waitUntil(() => merchant.shown(2)[0] === gid("Product", 4));
  // With a second lost answer, with an import between, and without a new write.
  merchant.shop.lostAnswers = 1;
  await expect(merchant.order(1, toIds([2, 1, 3, 4]))).rejects.toThrow();
  await waitUntil(() => merchant.shown(1)[0] === gid("Product", 2));
  await merchant.importAgain();
  expect(await Promise.all([1, 2, 3, 4].map(merchant.inCatalog))).toEqual(before);
  for (const id of [1, 3]) await merchant.order(id, toIds([2, 1, 4, 3]));
  for (const id of [1, 2, 3, 4]) await merchant.restore(id);
  expect([1, 2, 3, 4].map(merchant.shown)).toEqual(before);
  expect([1, 4].map(merchant.sortOrderOf)).toEqual(["MANUAL", "PRICE_DESC"]);
}, 60_000);

it.concurrent("knows a part of its change when the answer of Shopify is lost", async () => {
  const numbers = Array.from({ length: 600 }, (_, index) => index + 1);
  const merchant = await installShop(
    numbers.map((id) => product(id)),
    [{ id: 1, title: "All", productIds: numbers }],
  );
  const { reorders } = merchant.shop;
  /** The first part arrives, but the server does not know it and stops. */
  async function loseAnswer(work: () => Promise<boolean>) {
    const before = merchant.shown(1);
    merchant.shop.lostAnswers = 1;
    await expect(work()).rejects.toThrow();
    await waitUntil(() => merchant.shown(1).join() !== before.join());
  }
  await loseAnswer(() => merchant.order(1, toIds(numbers.toReversed())));
  await loseAnswer(() => merchant.restore(1));
  expect(reorders).toEqual([250, 250]);
  expect(await merchant.restore(1)).toBe(true);
  expect(merchant.shown(1)).toEqual(toIds(numbers));
}, 60_000);

it.concurrent("follows a price while the first change is not sure", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [{ id: 1, title: "All", sortOrder: "PRICE_DESC", productIds: [1, 2, 3] }],
  );
  merchant.shop.lostAnswers = 1;
  await expect(merchant.order(1, toIds([2, 1, 3]))).rejects.toThrow();
  expect(merchant.sortOrderOf(1)).toBe("MANUAL");
  merchant.shop.store = {
    ...merchant.shop.store,
    products: [product(1, 25), product(2, 20), product(3, 30)],
  };
  await merchant.follow(1);
  expect(await merchant.inCatalog(1)).toEqual(toIds([3, 1, 2]));
}, 60_000);

it.concurrent("does not replace a newer choice of the merchant with an old read", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [{ id: 1, title: "All", sortOrder: "ALPHA_ASC", productIds: [2, 3, 1] }],
  );
  const id = gid("Collection", 1);
  await merchant.order(1, toIds([3, 1, 2]));
  const read = async () => {
    const saved = (await readMerchantOrders(pool, merchant.domain, [id])).get(id);
    if (!saved) throw new Error("Primrow saved no order");
    return saved;
  };
  const old = await read();
  merchant.change(1, { sortOrder: "PRICE_ASC" });
  await merchant.order(1, toIds([3, 1, 2]));
  await updateMerchantOrder(pool, merchant.domain, id, old, { ...old, sortOrder: "ALPHA_DESC" });
  expect(await read()).toMatchObject({ sortOrder: "PRICE_ASC" });
  // Two reads at the same time: the first one that saves its order wins.
  const both = await read();
  await updateMerchantOrder(pool, merchant.domain, id, both, { ...both, sortOrder: "PRICE_DESC" });
  await updateMerchantOrder(pool, merchant.domain, id, both, { ...both, sortOrder: "CREATED" });
  await merchant.restore(1);
  expect(merchant.sortOrderOf(1)).toBe("PRICE_DESC");
}, 60_000);

it.concurrent("does not save an old read when a newer row has the same values", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [{ id: 1, title: "All", sortOrder: "PRICE_DESC", productIds: [2, 3, 1] }],
  );
  const ours = toIds([1, 3, 2]);
  await merchant.order(1, ours);
  // The merchant selects the same order again. We write again while the server reads that choice.
  merchant.change(1, { sortOrder: "PRICE_DESC" });
  let pages = 0;
  merchant.shop.onCollectionPage = () => {
    // The second read is the one of the order that shoppers see.
    if (++pages < 2) return;
    merchant.shop.onCollectionPage = undefined;
    return merchant.order(1, ours);
  };
  await merchant.follow(1);
  expect(merchant.shown(1)).toEqual(ours);
  for (let reads = 0; reads < 2; reads++) {
    await merchant.follow(1);
    expect(await merchant.inCatalog(1)).toEqual(toIds([3, 2, 1]));
  }
  await merchant.restore(1);
  expect(merchant.sortOrderOf(1)).toBe("PRICE_DESC");
}, 60_000);

it.concurrent("decides nothing after a lost answer until Shopify is ready", async () => {
  const merchant = await installShop(
    [1, 2, 3, 4, 5].map((id) => product(id)),
    [1, 2, 3].map((id) => ({ id, title: "By hand", productIds: [1, 2, 3, 4] })),
  );
  const ours = toIds([4, 1, 3, 2]);
  merchant.shop.reorderMs = 3000;
  await Promise.all(
    [1, 2, 3].map(async (id) => {
      merchant.shop.lostAnswers++;
      await expect(merchant.order(id, ours)).rejects.toThrow();
    }),
  );
  // Shopify still shows the first order, or a new member. A read must not forget our change.
  merchant.change(2, { productIds: [1, 2, 3, 4, 5] });
  await Promise.all([1, 2].map((id) => merchant.follow(id)));
  await expect(merchant.restore(1)).rejects.toThrow("not sure");
  await expect(merchant.order(3, toIds([2, 1, 3, 4]))).rejects.toThrow("not sure");
  expect(merchant.shown(1)).toEqual(toIds([1, 2, 3, 4]));

  await waitUntil(() => [1, 2, 3].every((id) => merchant.shown(id)[0] === ours[0]));
  merchant.shop.reorderMs = 50;
  await Promise.all([1, 2].map((id) => merchant.follow(id)));
  expect(await merchant.inCatalog(1)).toEqual(toIds([1, 2, 3, 4]));
  expect(await merchant.inCatalog(2)).toEqual(toIds([1, 2, 3, 4, 5]));
  await merchant.order(3, toIds([2, 1, 3, 4]));
  for (const id of [1, 3]) {
    await merchant.restore(id);
    expect(merchant.shown(id)).toEqual(toIds([1, 2, 3, 4]));
  }
}, 60_000);

it.concurrent("uses the order that Shopify shows when a change did not arrive in time", async () => {
  const merchant = await installShop(
    [1, 2, 3, 4].map((id) => product(id)),
    [1, 2].map((id) => ({ id, title: "By hand", productIds: [1, 2, 3, 4] })),
  );
  for (const id of [1, 2]) {
    merchant.shop.lostAnswers = 1;
    await expect(merchant.order(id, toIds([4, 1, 3, 2]))).rejects.toThrow();
  }
  await waitUntil(() => merchant.shown(2)[0] === gid("Product", 4));
  // The merchant moves the products by hand.
  for (const id of [1, 2]) merchant.change(id, { productIds: [3, 1, 4, 2] });
  await expect(merchant.order(1, toIds([2, 1, 3, 4]))).rejects.toThrow("not sure");
  await pool.query(
    "update shopify_collection_order set sent_at = now() - interval '1 hour' where shop = $1",
    [merchant.domain],
  );
  await merchant.follow(2);
  expect(await merchant.inCatalog(2)).toEqual(toIds([3, 1, 4, 2]));
  await merchant.order(1, toIds([2, 1, 3, 4]));
  for (const id of [1, 2]) await merchant.restore(id);
  expect([1, 2].map(merchant.shown)).toEqual([toIds([3, 1, 4, 2]), toIds([3, 1, 4, 2])]);
}, 60_000);

it.concurrent("knows the owner of a collection with no product, or with only new ones", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30), product(4, 40), product(5, 50)],
    [
      { id: 1, title: "By price", sortOrder: "PRICE_DESC", productIds: [] },
      { id: 2, title: "By hand", productIds: [1, 2] },
    ],
  );
  for (const id of [1, 2]) {
    merchant.shop.lostAnswers = 1;
    await expect(merchant.order(id, toIds([2, 1]))).rejects.toThrow();
  }
  await waitUntil(() => merchant.shown(2)[0] === gid("Product", 2));
  for (const id of [1, 2]) merchant.change(id, { productIds: [5, 3, 4] });
  await merchant.order(1, toIds([3, 5, 4]));
  expect(merchant.shown(1)).toEqual(toIds([3, 5, 4]));
  await pool.query(
    "update shopify_collection_order set sent_at = now() - interval '1 hour' where shop = $1",
    [merchant.domain],
  );
  await merchant.follow(2);
  expect(await merchant.inCatalog(2)).toEqual(toIds([5, 3, 4]));
  for (const id of [1, 2]) await merchant.restore(id);
  expect(merchant.sortOrderOf(1)).toBe("PRICE_DESC");
  expect(merchant.shown(2)).toEqual(toIds([5, 3, 4]));
}, 60_000);

it.concurrent("tries again immediately when a new sort order of the merchant stops its moves", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [{ id: 1, title: "By hand", productIds: [2, 3, 1] }],
  );
  merchant.shop.onCollectionPage = () => {
    merchant.shop.onCollectionPage = undefined;
    merchant.change(1, { sortOrder: "PRICE_DESC" });
  };
  await expect(merchant.order(1, toIds([1, 3, 2]))).rejects.toThrow("Can't reorder products");
  await merchant.order(1, toIds([1, 3, 2]));
  expect(merchant.shown(1)).toEqual(toIds([1, 3, 2]));
  await merchant.restore(1);
  expect(merchant.sortOrderOf(1)).toBe("PRICE_DESC");
}, 60_000);

it("trusts only an answer that proves that Shopify did nothing", () => {
  const sure = [
    new NoAccessError("The merchant must open the app"),
    refusedQuery(["THROTTLED"]),
    refusedQuery(["ACCESS_DENIED"]),
    refusedQuery(["USER_ERROR"]),
    ...[401, 403, 429].map((status) => new ShopifyError("Refused", status)),
  ];
  const unsure = [
    new TypeError("No change in the answer"),
    new ShopifyError("Shopify did not answer"),
    ...["no code", "no data", "INTERNAL_SERVER_ERROR", "TIMEOUT"].map((code) =>
      refusedQuery([code]),
    ),
    refusedQuery(["ACCESS_DENIED", "INTERNAL_SERVER_ERROR"]),
    ...[200, 408, 500, 502].map((status) => new ShopifyError("Refused", status)),
  ];
  expect(sure.filter((error) => !isRefusal(error))).toEqual([]);
  expect(unsure.filter(isRefusal)).toEqual([]);
});

it.concurrent("keeps its order when a read ends before the answer of Shopify", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [
      { id: 1, title: "By hand", productIds: [1, 2, 3] },
      { id: 2, title: "By price", sortOrder: "PRICE_ASC", productIds: [1, 2, 3] },
    ],
  );
  const ours = toIds([3, 1, 2]);
  // The first change is complete, but the job of the moves is not.
  merchant.shop.reorderMs = 1500;
  const writing = Promise.all([1, 2].map((id) => merchant.order(id, ours)));
  await waitUntil(() => merchant.shop.reorders.length === 2);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const { rows } = await pool.query(
    "select first_change, sent_at from shopify_collection_order where shop = $1",
    [merchant.domain],
  );
  const accepted = { first_change: null, sent_at: null };
  expect(rows).toEqual([accepted, accepted]);
  await Promise.all([1, 2].map((id) => merchant.follow(id)));
  await writing;
  await Promise.all([1, 2].map((id) => merchant.follow(id)));
  for (const id of [1, 2]) {
    expect(await merchant.inCatalog(id)).toEqual(toIds([1, 2, 3]));
    await merchant.restore(id);
  }
  expect([1, 2].map(merchant.shown)).toEqual([toIds([1, 2, 3]), toIds([1, 2, 3])]);
}, 60_000);

it.concurrent("completes an import with a bad collection and a collection whose members changed", async () => {
  const merchant = await installShop(
    [product(1, 10), product(2, 20), product(3, 30)],
    [
      { id: 1, title: "Lamp", productIds: [1] },
      { id: 2, title: "Lamps", sortOrder: "PRICE_ASC", productIds: [2, 1] },
      { id: 3, title: "More lamps", productIds: [1] },
    ],
  );
  // No collection of Shopify can break a rule of the database now, so this test adds a rule.
  await pool.query(
    "alter table collection add constraint test check (title->>'en' <> 'Refused') not valid",
  );
  await merchant.order(2, toIds([2, 1]));
  merchant.change(1, { title: "Refused" });
  merchant.shop.isHeld = true;
  const { length } = merchant.shop.operations;
  const importing = merchant.importAgain();
  await waitUntil(() => merchant.shop.operations.length === length + 1);
  merchant.shop.isHeld = false;
  await waitUntil(() => merchant.shop.operations.length === length + 2);
  merchant.change(2, { productIds: [2, 1, 3] });
  await importing;
  expect(merchant.shop.operations, "no second try").toHaveLength(length + 2);
  expect(await merchant.inCatalog(2)).toEqual(toIds([1, 2, 3]));
}, 60_000);

it.concurrent("continues a write after Shopify asks for a pause", async () => {
  const merchant = await installShop(
    [product(1), product(2)],
    [{ id: 1, title: "All", productIds: [1, 2] }],
  );
  // The next request after the read is the first change.
  merchant.shop.onCollectionPage = () => {
    merchant.shop.onCollectionPage = undefined;
    setImmediate(() => {
      merchant.shop.throttled = 1;
    });
  };
  expect(await merchant.order(1, toIds([2, 1]))).toBe(true);
  expect(merchant.shop.throttled).toBe(0);
  expect(merchant.shown(1)).toEqual(toIds([2, 1]));
}, 60_000);

it.concurrent("writes a large collection in parts, and only the difference", async () => {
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

it.concurrent("corrects the order when the members change during the write", async () => {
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

it.concurrent("lets only one process write a collection at a time", async () => {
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

it.concurrent("changes nothing without the permission, and nothing for a collection that is gone", async () => {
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
