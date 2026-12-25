// UMA-300: the catalog and the index follow each change on Shopify.
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Catalog, CatalogDriver } from "./catalog-driver.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import type { SearchDriver, SearchTools } from "./search-driver.ts";
import type { ShopifyDriver } from "./shopify-import.test.ts";
import { type FalseShop, type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestCollection, type TestProduct, type TestStore } from "./shopify-store.ts";

/** `packages/shopify/src/acceptance-driver.ts` exports a `driver` that is also a `ComparisonDriver`. */
export interface ComparisonDriver {
  /**
   * Makes the next regular comparison with Shopify due now, and does not wait for it. "recent" is
   * the frequent one, which looks for items that changed since the last comparison. "full" is the
   * rare one, which looks at the full catalog.
   */
  requestComparison(databaseUrl: string, shop: string, type: "recent" | "full"): Promise<void>;
}

/** The limit from a product change on Shopify to the index. */
const LIMIT_MS = 10_000;
const TEST_MS = 90_000;
const britain = gid("Market", 1);

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
let catalog: Catalog;
let search: SearchTools;
let shopifyDriver: ShopifyDriver & ComparisonDriver;

async function load<T>(path: string): Promise<T> {
  const file = new URL(`../../packages/${path}/src/acceptance-driver.ts`, import.meta.url);
  if (!existsSync(file)) throw new Error(`The part does not exist: no packages/${path}`);
  return (await import(file.href)).driver;
}

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url);
  await server.start();
  shopifyDriver = await load<ShopifyDriver & ComparisonDriver>("shopify");
  catalog = await (await load<CatalogDriver>("core")).open(database.url);
  search = await (await load<SearchDriver>("search")).open({
    database: database.url,
    engine: engine.url,
  });
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([catalog?.close(), search?.close(), server?.crash(), shopify?.close()]);
  await database?.stop();
});

const newStore = (products: TestProduct[], collections: TestCollection[] = []): TestStore => ({
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products,
  collections,
});

// `expect.poll` does not operate in tests that run together.
const waitUntil = (description: string, isTrue: () => Promise<boolean>, timeout = LIMIT_MS) =>
  vi.waitFor(async () => expect(await isTrue().catch(() => false), description).toBe(true), {
    timeout,
    interval: 50,
  });

const isImported = async (domain: string) =>
  ((await (await server.readImport(domain)).json()) as { state: string }).state === "done";

const waitForImport = (domain: string) =>
  waitUntil("the import is done", () => isImported(domain), 60_000);

let shopCount = 0;
/** Installs the app on a new shop, and gives the tools to change that shop. */
async function installShop(store: TestStore) {
  const domain = `changes-${++shopCount}.myshopify.com`;
  const shop = shopify.addShop(domain, store);
  expect((await server.openApp(domain)).status).toBe(200);
  await waitForImport(domain);
  const storeId = await shopifyDriver.findStoreId(database.url, domain);
  const context = { locale: "en", market: britain };
  const find = async (text: string) =>
    (await search.search(storeId, { text, ...context })).map((id) => Number(id.split("/").at(-1)));
  // The limit for a change is not the limit for the first index of a store.
  const [first] = store.products;
  const importedAt = Date.now();
  if (first)
    await waitUntil("the index is ready", async () => (await find(first.title)).length > 0, 60_000);
  const duration = Date.now() - importedAt;
  if (duration > LIMIT_MS) console.log(`The first index needed ${duration} ms:\n${server.log}`);

  return {
    domain,
    shop,
    storeId,
    find,
    readProduct: (id: number) => catalog.readProduct(storeId, gid("Product", id), context),
    readCollection: (id: number) => catalog.readCollection(storeId, gid("Collection", id), context),
    ...changesOf(shop, domain),
  };
}

/** Each function changes the data on Shopify. Only `send` and the functions that use it tell Primrow. */
function changesOf(shop: FalseShop, domain: string) {
  async function send(topic: string, payload: object) {
    expect((await server.sendWebhook(domain, topic, payload)).status).toBe(200);
  }
  /** The fields that the subscription asks for. */
  const describe = (type: string, id: number, updatedAt?: Date) => ({
    id,
    admin_graphql_api_id: gid(type, id),
    ...(updatedAt && { updated_at: updatedAt.toISOString() }),
  });

  function setProduct(id: number, changes: Partial<TestProduct>) {
    const { store } = shop;
    const old = store.products.find((product) => product.id === id);
    const product = { title: "", ...old, ...changes, id, updatedAt: new Date() };
    // A new list, because an import can read the old one.
    shop.store = {
      ...store,
      products: old
        ? store.products.map((each) => (each === old ? product : each))
        : [...store.products, product],
    };
    return () =>
      send(old ? "products/update" : "products/create", describe("Product", id, product.updatedAt));
  }
  function removeProduct(id: number) {
    const { store } = shop;
    shop.store = { ...store, products: store.products.filter((each) => each.id !== id) };
    // The real Shopify sends only the number of a deleted item.
    return () => send("products/delete", { id });
  }
  function setCollection(id: number, changes: Partial<TestCollection>) {
    const { store } = shop;
    const old = store.collections.find((each) => each.id === id);
    const collection = { title: "", productIds: [], ...old, ...changes, id, updatedAt: new Date() };
    shop.store = {
      ...store,
      collections: [...store.collections.filter((each) => each !== old), collection],
    };
    return () =>
      send(
        old ? "collections/update" : "collections/create",
        describe("Collection", id, collection.updatedAt),
      );
  }
  function removeCollection(id: number) {
    const { store } = shop;
    shop.store = { ...store, collections: store.collections.filter((each) => each.id !== id) };
    return () => send("collections/delete", { id });
  }
  return { send, setProduct, removeProduct, setCollection, removeCollection };
}

const numbered = (count: number, title: string): TestProduct[] =>
  Array.from({ length: count }, (_, index) => ({ id: index + 1, title: `${title} ${index + 1}` }));

// Each `it.concurrent` test has its own shop and waits most of the time, so they run together.
it.concurrent("follows new, changed and deleted products and collections", {
  timeout: TEST_MS,
}, async () => {
  const merchant = await installShop(
    newStore(
      [
        { id: 1, title: "Lamp" },
        { id: 2, title: "Chair" },
        { id: 3, title: "Table" },
      ],
      [
        { id: 1, title: "Light", productIds: [1] },
        { id: 2, title: "Wood", productIds: [2, 3] },
      ],
    ),
  );
  await merchant.setProduct(1, {
    title: "Lantern",
    variants: [{ value: "Default Title", price: 25 }],
  })();
  await merchant.setProduct(2, { status: "DRAFT" })();
  await merchant.removeProduct(3)();
  await merchant.setProduct(4, { title: "Sofa" })();
  await merchant.setCollection(1, { title: "Bright", productIds: [4, 1] })();
  await merchant.removeCollection(2)();
  await merchant.setCollection(3, { title: "Soft", productIds: [4] })();

  await waitUntil("the index has the new products", async () => {
    const found = await Promise.all(
      ["lantern", "sofa", "lamp", "chair", "table"].map(merchant.find),
    );
    return JSON.stringify(found) === "[[1],[4],[],[],[]]";
  });
  expect((await merchant.readProduct(1))?.variants[0]?.price).toEqual({
    amount: 25,
    currency: "GBP",
  });
  await waitUntil("the collections are current", async () => {
    const [first, second, third] = await Promise.all([1, 2, 3].map(merchant.readCollection));
    return first?.title === "Bright" && second === undefined && third?.title === "Soft";
  });
  expect((await merchant.readCollection(1))?.productIds).toEqual(
    [4, 1].map((id) => gid("Product", id)),
  );
});

it.concurrent("reads a product and a collection that need more than one page", {
  timeout: TEST_MS,
}, async () => {
  const merchant = await installShop(
    newStore(numbered(600, "Bead"), [{ id: 1, title: "Box", productIds: [1] }]),
  );
  const variants = Array.from({ length: 600 }, (_, index) => ({
    value: `V${index}`,
    price: index + 1,
  }));
  const productIds = merchant.shop.store.products.map(({ id }) => id).toReversed();
  await merchant.setProduct(1, {
    title: "Necklace",
    option: { name: "Size" },
    variants,
    images: 300,
  })();
  await merchant.setCollection(1, { productIds })();
  await waitUntil(
    "the product is in the index",
    async () => (await merchant.find("necklace")).length === 1,
  );
  expect((await merchant.readProduct(1))?.variants.map(({ price }) => price?.amount)).toEqual(
    variants.map(({ price }) => price),
  );
  await waitUntil(
    "the collection has all products",
    async () => (await merchant.readCollection(1))?.productIds.length === 600,
  );
  expect((await merchant.readCollection(1))?.productIds).toEqual(
    productIds.map((id) => gid("Product", id)),
  );
});

it.concurrent("accepts duplicate, late and unknown webhooks", { timeout: TEST_MS }, async () => {
  const merchant = await installShop(newStore(numbered(3, "Cup")));
  const sendFirst = merchant.setProduct(1, { title: "Mug" });
  const sendSecond = merchant.setProduct(1, { title: "Glass" });
  const sendUpdate = merchant.setProduct(2, { title: "Bowl" });
  const sendDeletion = merchant.removeProduct(2);
  // The newest change arrives first, and each webhook arrives two times.
  await Promise.all([sendSecond(), sendDeletion()]);
  await waitUntil("the last state", async () => (await merchant.find("glass")).length === 1);
  await Promise.all([sendFirst(), sendUpdate(), sendSecond(), sendDeletion(), sendFirst()]);
  // Other items, other stores and other topics must not stop the work.
  await merchant.send("products/update", { id: 99, admin_graphql_api_id: gid("Product", 99) });
  await merchant.send("products/update", {});
  await merchant.send("themes/publish", { id: 1 });
  expect(
    (await server.sendWebhook("unknown.myshopify.com", "products/update", { id: 1 })).status,
  ).toBe(200);

  await merchant.setProduct(3, { title: "Plate" })();
  await waitUntil("a later change", async () => (await merchant.find("plate")).length === 1);
  await sleep(2000);
  expect((await merchant.readProduct(1))?.title).toBe("Glass");
  expect(await merchant.readProduct(2)).toBeUndefined();
  expect((await catalog.listProductIds(merchant.storeId)).sort()).toEqual(
    [1, 3].map((id) => gid("Product", id)),
  );
});

it.concurrent("keeps a change that arrives while an import reads older data", {
  timeout: TEST_MS,
}, async () => {
  const merchant = await installShop(
    newStore(
      [
        { id: 1, title: "Boot" },
        { id: 2, title: "Shoe" },
        { id: 3, title: "Sock" },
      ],
      [{ id: 1, title: "Feet", productIds: [1, 2] }],
    ),
  );
  // The false Shopify makes the file of the products now, and gives it to the server later.
  merchant.shop.isHeld = true;
  const { length } = merchant.shop.operations;
  await shopifyDriver.requestComparison(database.url, merchant.domain, "full");
  await waitUntil("a new import starts", async () => merchant.shop.operations.length > length);

  await merchant.setProduct(1, { title: "Sandal" })();
  await merchant.removeProduct(2)();
  await merchant.setProduct(4, { title: "Slipper" })();
  await merchant.setCollection(1, { title: "Toes" })();
  // A change must not wait for the end of the import.
  await waitUntil("the changes are in the index", async () => {
    const found = await Promise.all(["sandal", "slipper", "shoe"].map(merchant.find));
    return JSON.stringify(found) === "[[1],[4],[]]";
  });
  expect(await isImported(merchant.domain)).toBe(false);

  merchant.shop.isHeld = false;
  await waitForImport(merchant.domain);
  expect((await catalog.listProductIds(merchant.storeId)).sort()).toEqual(
    [1, 3, 4].map((id) => gid("Product", id)),
  );
  expect((await merchant.readProduct(1))?.title).toBe("Sandal");
  expect((await merchant.readCollection(1))?.title).toBe("Toes");
  await sleep(2000);
  expect(await Promise.all(["sandal", "slipper", "shoe", "boot"].map(merchant.find))).toEqual([
    [1],
    [4],
    [],
    [],
  ]);
});

it.concurrent("repairs a missed webhook with the regular comparison", {
  timeout: TEST_MS,
}, async () => {
  const merchant = await installShop(
    newStore(numbered(4, "Pen"), [{ id: 1, title: "Office", productIds: [1] }]),
  );
  // The first look at the fixed prices can start an import, which these changes did not cause.
  let length: number;
  do {
    length = merchant.shop.operations.length;
    await shopifyDriver.requestComparison(database.url, merchant.domain, "recent");
    await sleep(2000);
    await waitForImport(merchant.domain);
  } while (merchant.shop.operations.length > length);
  merchant.setProduct(1, { title: "Pencil" });
  merchant.setProduct(5, { title: "Eraser" });
  merchant.setCollection(1, { title: "School" });
  await sleep(1500);
  expect(await merchant.find("pencil"), "no webhook, no change").toEqual([]);
  await shopifyDriver.requestComparison(database.url, merchant.domain, "recent");
  await waitUntil("the changed products", async () => {
    const found = await Promise.all(["pencil", "eraser"].map(merchant.find));
    return JSON.stringify(found) === "[[1],[5]]";
  });
  await waitUntil(
    "the collection",
    async () => (await merchant.readCollection(1))?.title === "School",
  );
  expect(merchant.shop.operations.length, "a few changes do not need an import").toBe(length);

  // The time of the last change does not show a deleted product or a new market price.
  merchant.removeProduct(2);
  await shopifyDriver.requestComparison(database.url, merchant.domain, "full");
  await waitUntil("the deletion", async () => !(await merchant.find("pen")).includes(2), 30_000);
  await waitForImport(merchant.domain);

  merchant.shop.store = {
    ...merchant.shop.store,
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 3 }],
  };
  await shopifyDriver.requestComparison(database.url, merchant.domain, "recent");
  await waitUntil(
    "the price after a change of the market",
    async () => (await merchant.readProduct(3))?.variants[0]?.price?.amount === 30,
    30_000,
  );
});

// This test stops the server, so it runs alone.
it("continues after a crash, and when Shopify is busy", { timeout: TEST_MS }, async () => {
  const merchant = await installShop(newStore(numbered(2, "Ring")));
  merchant.shop.latency = 1000;
  await merchant.setProduct(1, { title: "Bracelet" })();
  await server.crash();
  await server.start();
  await waitUntil(
    "the change from before the crash",
    async () => (await merchant.find("bracelet")).length === 1,
  );
  merchant.shop.latency = 0;
  merchant.shop.throttled = 3;
  await merchant.setProduct(2, { title: "Earring" })();
  await waitUntil(
    "the change after the refusals",
    async () => (await merchant.find("earring")).length === 1,
  );
});

// This test measures time, so it runs alone.
it("needs less than 10 seconds for 95 % of the changes", { timeout: TEST_MS }, async () => {
  const count = 100;
  const merchant = await installShop(newStore(numbered(count, "Coat")));
  const busy = await installShop(newStore(numbered(5000, "Bolt")));
  for (const { shop } of [merchant, busy]) shop.latency = 200;

  // A different merchant changes all products at the same time.
  const updatedAt = new Date();
  busy.shop.store = newStore(numbered(5000, "Screw").map((product) => ({ ...product, updatedAt })));
  const sendMany = async () => {
    for (let id = 1; id <= 5000; id += 50) {
      await Promise.all(
        Array.from({ length: 50 }, (_, index) =>
          busy.send("products/update", {
            id: id + index,
            admin_graphql_api_id: gid("Product", id + index),
            updated_at: updatedAt.toISOString(),
          }),
        ),
      );
    }
  };
  const starts = new Map<number, number>();
  const sendEach = async () => {
    for (let id = 1; id <= count; id++) {
      starts.set(id, Date.now());
      await merchant.setProduct(id, { title: `Jacket ${id}` })();
      await sleep(100);
    }
  };
  const work = Promise.all([sendMany(), sendEach()]);
  const durations = new Map<number, number>();
  await waitUntil(
    "all changes are in the index",
    async () => {
      for (const id of await merchant.find("jacket")) {
        if (!durations.has(id)) durations.set(id, Date.now() - (starts.get(id) ?? 0));
      }
      return durations.size === count;
    },
    60_000,
  );
  await work;
  const sorted = [...durations.values()].toSorted((a, b) => a - b);
  console.log(
    `From a change to the index: median ${sorted[count / 2]} ms, p95 ${sorted[count * 0.95]} ms`,
  );
  expect(sorted[count * 0.95]).toBeLessThan(LIMIT_MS);
  await waitUntil(
    "the 5000 changes of the other merchant",
    async () => (await busy.readProduct(5000))?.title === "Screw 5000",
    60_000,
  );
});
