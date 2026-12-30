// UMA-311: a collection page of the Shopify theme has the order of the rules.
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import {
  gid,
  listMembers,
  type TestCollection,
  type TestProduct,
  type TestStore,
} from "./shopify-store.ts";

/** A change of the rules, of a product or of the time must be on Shopify after this time. */
const IN_TIME = { timeout: 40_000, interval: 200 };
const TEST_MS = 180_000;
const collection = (id: number) => gid("Collection", id);
const products = (...ids: number[]) => ids.map((id) => gid("Product", id));

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

const LAMPS: TestProduct[] = [1, 2, 3, 4, 5, 6].map((id) => ({
  id,
  title: `Lamp ${id}`,
  variants: [{ value: "Default Title", price: id * 10 }],
  ...(id === 4 && { tags: ["new"] }),
}));

let shopCount = 0;
async function openShop(collections: TestCollection[]) {
  const domain = `orders-${++shopCount}.myshopify.com`;
  const store: TestStore = {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: LAMPS,
    collections,
  };
  const shop = await installShop(server, shopify, domain, store);
  const { source } = shop;
  const find = (id: number) => source.store.collections.find((each) => each.id === id);
  const list = (id: number) =>
    shop.get(`collections/${encodeURIComponent(collection(id))}/products`);
  // The places in the collections come into the index after the products.
  await vi.waitFor(async () => expect((await list(1)).total).toBeGreaterThan(0), IN_TIME);
  return {
    ...shop,
    /** What the collection page of the theme shows. */
    shown(id: number) {
      const found = find(id);
      return found ? listMembers(source.store, found).map((each) => gid("Product", each.id)) : [];
    },
    sortOrderOf: (id: number) => find(id)?.sortOrder,
    ids: async (id: number) => (await list(id)).products.map((each) => each.id),
    turn: async (on: boolean, id: number) =>
      (
        await shop.send(
          on ? "PUT" : "DELETE",
          `collection-orders/${encodeURIComponent(collection(id))}`,
        )
      ).status,
    async orders() {
      const response = await shop.send("GET", "collection-orders");
      expect(response.status).toBe(200);
      return (await response.json()) as {
        permitted: boolean;
        collections: { id: string; state: string; failure?: string }[];
      };
    },
    async publish(...rules: object[]) {
      const saved = await shop.send("PUT", "rules/draft", { rules });
      expect(saved.status).toBe(200);
      const { version } = (await saved.json()) as { version: number };
      expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
    },
    async change(id: number, changes: Partial<TestCollection>) {
      const updatedAt = new Date();
      const { store } = source;
      const change = (each: TestCollection) =>
        each.id === id ? { ...each, ...changes, updatedAt } : each;
      source.store = { ...store, collections: store.collections.map(change) };
      const answer = await server.sendWebhook(domain, "collections/update", { id });
      expect(answer.status).toBe(200);
    },
    async changeProduct(id: number, changes: Partial<TestProduct>) {
      const updatedAt = new Date();
      const { store } = source;
      const change = (each: TestProduct) =>
        each.id === id ? { ...each, ...changes, updatedAt } : each;
      source.store = { ...store, products: store.products.map(change) };
      const answer = await server.sendWebhook(domain, "products/update", { id });
      expect(answer.status).toBe(200);
    },
    async permit(canWrite: boolean) {
      source.canWrite = canWrite;
      const current = canWrite ? ["read_products", "write_products"] : ["read_products"];
      const answer = await server.sendWebhook(domain, "app/scopes_update", { current });
      expect(answer.status).toBe(200);
    },
  };
}

const ALL = [1, 2, 3, 4, 5, 6];

it.concurrent("gives the theme the order of the rules until the merchant turns it off", {
  timeout: TEST_MS,
}, async () => {
  const shop = await openShop([
    { id: 1, title: "All", sortOrder: "PRICE_DESC", productIds: ALL },
    { id: 2, title: "Same", sortOrder: "PRICE_DESC", productIds: ALL },
  ]);
  await shop.publish({
    collections: [collection(1), collection(2)],
    pin: products(2),
    boost: [{ filter: "tag", values: ["new"] }],
    bury: [{ filter: "available", values: ["false"] }],
    hide: [{ products: products(6) }],
  });
  expect(await shop.orders()).toEqual({ permitted: true, collections: [] });
  expect(await shop.turn(true, 1)).toBe(204);

  // A hidden product is last, because Shopify cannot hide it in one collection.
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(products(2, 4, 5, 3, 1, 6)), IN_TIME);
  await vi.waitFor(
    async () =>
      expect((await shop.orders()).collections).toEqual([{ id: collection(1), state: "written" }]),
    IN_TIME,
  );
  expect(shop.shown(2), "a collection that the merchant did not turn on").toEqual(
    products(6, 5, 4, 3, 2, 1),
  );
  expect(shop.sortOrderOf(2)).toBe("PRICE_DESC");

  // The stock of a product, the price that decides the order of the merchant, and the rules.
  await shop.changeProduct(5, {
    variants: [{ value: "Default Title", price: 50, isSoldOut: true }],
  });
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(products(2, 4, 3, 1, 5, 6)), IN_TIME);
  await shop.changeProduct(1, { variants: [{ value: "Default Title", price: 99 }] });
  await shop.change(1, {});
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(products(2, 4, 1, 3, 5, 6)), IN_TIME);
  await shop.publish({ collections: [collection(1)], pin: products(3) });
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(products(3, 1, 6, 5, 4, 2)), IN_TIME);
  await vi.waitFor(async () => expect(await shop.ids(1)).toEqual(shop.shown(1)), IN_TIME);

  expect(await shop.turn(false, 1)).toBe(204);
  await vi.waitFor(async () => expect((await shop.orders()).collections).toEqual([]), IN_TIME);
  expect(shop.sortOrderOf(1)).toBe("PRICE_DESC");
  expect(shop.shown(1)).toEqual(products(1, 6, 5, 4, 3, 2));
});

// UMA-324: Shopify has one order for the shoppers of all markets.
it.concurrent("gives the theme only the rules for all markets", { timeout: TEST_MS }, async () => {
  const shop = await openShop([{ id: 1, title: "All", productIds: ALL }]);
  await shop.publish(
    { collections: [collection(1)], markets: [gid("Market", 1)], pin: products(5) },
    { collections: [collection(1)], pin: products(3) },
  );
  expect(await shop.turn(true, 1)).toBe(204);
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(products(3, 1, 2, 4, 5, 6)), IN_TIME);
});

it.concurrent("follows the start and the end of a rule", { timeout: TEST_MS }, async () => {
  const shop = await openShop([{ id: 1, title: "All", productIds: ALL }]);
  await shop.turn(true, 1);
  const start = Date.now() + 5000;
  const end = start + 40_000;
  await shop.publish({
    collections: [collection(1)],
    pin: products(6),
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(end).toISOString(),
  });
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(products(6, 1, 2, 3, 4, 5)), IN_TIME);
  expect(Date.now()).toBeGreaterThan(start);
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(products(...ALL)), {
    timeout: 80_000,
    interval: 200,
  });
  expect(Date.now()).toBeGreaterThan(end);
});

it.concurrent("writes its order again when the merchant changes the order on Shopify", {
  timeout: TEST_MS,
}, async () => {
  const shop = await openShop([{ id: 1, title: "All", productIds: ALL }]);
  await shop.publish({ collections: [collection(1)], pin: products(6) });
  await shop.turn(true, 1);
  const ours = products(6, 1, 2, 3, 4, 5);
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(ours), IN_TIME);
  // The server also looks again after a change during its write. This change comes after the write.
  await vi.waitFor(
    async () => expect((await shop.orders()).collections[0]?.state).toBe("written"),
    IN_TIME,
  );

  // By hand, and then with a different sort order. That one is the new order of the merchant.
  await shop.change(1, { productIds: [5, 4, 3, 2, 1, 6] });
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(ours), IN_TIME);
  await shop.change(1, { sortOrder: "PRICE_DESC" });
  await vi.waitFor(() => expect(shop.shown(1)).toEqual(products(6, 5, 4, 3, 2, 1)), IN_TIME);
  await vi.waitFor(() => expect(shop.sortOrderOf(1)).toBe("MANUAL"), IN_TIME);
  await shop.turn(false, 1);
  await vi.waitFor(() => expect(shop.sortOrderOf(1)).toBe("PRICE_DESC"), IN_TIME);
});

it.concurrent("needs the permission of the merchant, and tells when it is gone", {
  timeout: TEST_MS,
}, async () => {
  const shop = await openShop([{ id: 1, title: "All", sortOrder: "ALPHA_ASC", productIds: ALL }]);
  await shop.permit(false);
  expect((await shop.orders()).permitted).toBe(false);
  expect(await shop.turn(true, 1)).toBe(409);
  expect((await shop.orders()).collections).toEqual([]);

  await shop.permit(true);
  await shop.publish({ collections: [collection(1)], pin: products(6) });
  expect(await shop.turn(true, 1)).toBe(204);
  expect(await shop.turn(true, 1), "the same request again").toBe(204);
  await vi.waitFor(() => expect(shop.shown(1)[0]).toBe(products(6)[0]), IN_TIME);
  expect(await shop.turn(true, 99), "a collection that does not exist").toBe(404);
  expect(await shop.turn(false, 99)).toBe(404);

  await shop.permit(false);
  await shop.publish({ collections: [collection(1)], pin: products(5) });
  await vi.waitFor(
    async () =>
      expect((await shop.orders()).collections).toEqual([
        { id: collection(1), state: "failed", failure: "not_permitted" },
      ]),
    IN_TIME,
  );
  // After many failures the next try is late, but the permission starts one immediately.
  await database.run(
    "update shopify_collection_order set due_at = now() + interval '1 hour' where failure = 'not_permitted'",
  );
  await shop.permit(true);
  await vi.waitFor(() => expect(shop.shown(1)[0]).toBe(products(5)[0]), IN_TIME);
  await vi.waitFor(
    async () =>
      expect((await shop.orders()).collections).toEqual([{ id: collection(1), state: "written" }]),
    IN_TIME,
  );
});

it.concurrent("asks Shopify for the permission, but believes newer news", {
  timeout: TEST_MS,
}, async () => {
  const shop = await openShop([{ id: 1, title: "All", productIds: ALL }]);
  await shop.permit(false);
  // Shopify gives no useful answer.
  shop.source.throttled = 1;
  expect(await shop.turn(true, 1)).toBe(409);

  // The merchant takes the permission away while Shopify answers with the old state.
  shop.source.canWrite = true;
  shop.source.latency = 1000;
  const turning = shop.turn(true, 1);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const current = ["read_products"];
  const answer = await server.sendWebhook(shop.domain, "app/scopes_update", { current });
  expect(answer.status).toBe(200);
  expect(await turning).toBe(409);

  shop.source.latency = 0;
  expect(await shop.turn(true, 1), "the next question gets the newest state").toBe(204);
});
