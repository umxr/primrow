// UMA-299: import the full catalog of a Shopify store in bulk.
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Catalog, CatalogDriver } from "./catalog-driver.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShop, type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct, type TestStore } from "./shopify-store.ts";

/** `packages/shopify/src/acceptance-driver.ts` exports `driver: ShopifyDriver`. */
export interface ShopifyDriver {
  /** Gives the ID of the store in the catalog. */
  findStoreId(databaseUrl: string, shop: string): Promise<string>;
}

/** The answer of `GET /shopify/import`. */
interface ImportStatus {
  state: "running" | "done" | "failed";
  /** A short code that tells the merchant what to do. Only a failed import has it. */
  reason?: string;
  products: { imported: number; skipped: number };
  collections: { imported: number; skipped: number };
}

const IMPORT_MS = 60_000;
const [britain, germany, nowhere] = [1, 2, 3].map((id) => gid("Market", id)) as [
  string,
  string,
  string,
];

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let catalog: Catalog;
let shopifyDriver: ShopifyDriver;

async function load<T>(path: string): Promise<T> {
  const file = new URL(path, import.meta.url);
  if (!existsSync(file)) throw new Error(`The import does not exist: no ${path}`);
  return ((await import(file.href)) as { driver: T }).driver;
}

beforeAll(async () => {
  shopifyDriver = await load<ShopifyDriver>("../../packages/shopify/src/acceptance-driver.ts");
  database = await startPostgres();
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url);
  await server.start();
  catalog = await (await load<CatalogDriver>("../../packages/core/src/acceptance-driver.ts")).open(
    database.url,
  );
}, 120_000);

afterAll(async () => {
  await catalog?.close();
  await server?.crash();
  await shopify?.close();
  await database?.stop();
});

const newStore = (changes: Partial<TestStore> = {}): TestStore => ({
  locales: [
    { locale: "en", published: true },
    { locale: "de", published: true },
    { locale: "fr", published: false },
  ],
  markets: [
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["DE", "AT"], currency: "EUR", rate: 2 },
    { id: 3, countries: ["JP"], currency: "JPY", rate: 100, isActive: false },
  ],
  definitions: [],
  products: [],
  collections: [],
  ...changes,
});

const simpleProducts = (count: number, changes: Partial<TestProduct> = {}): TestProduct[] =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    title: `Product ${index + 1}`,
    ...changes,
  }));

const ids = (products: TestProduct[]) => products.map(({ id }) => gid("Product", id)).sort();

let shopCount = 0;
/** Adds a shop with this data. The app is not installed on it. */
function addShop(store: TestStore) {
  const domain = `import-${++shopCount}.myshopify.com`;
  return { domain, shop: shopify.addShop(domain, store) };
}

async function openApp(domain: string) {
  expect((await server.openApp(domain)).status).toBe(200);
}

async function readStatus(domain: string): Promise<ImportStatus> {
  const response = await server.readImport(domain);
  expect(response.status).toBe(200);
  return (await response.json()) as ImportStatus;
}

async function waitUntil(description: string, isTrue: () => Promise<boolean>) {
  const end = Date.now() + IMPORT_MS;
  while (!(await isTrue())) {
    if (Date.now() > end) {
      throw new Error(`Not in time: ${description}\n${shopify.mistakes.join("\n")}\n${server.log}`);
    }
    await sleep(100);
  }
}

async function waitForEnd(domain: string, state: ImportStatus["state"] = "done") {
  let status = await readStatus(domain);
  await waitUntil(`the import is ${state}`, async () => {
    status = await readStatus(domain);
    return status.state !== "running";
  });
  expect(status.state, `${status.reason} ${shopify.mistakes.join("\n")}\n${server.log}`).toBe(
    state,
  );
  return status;
}

/** Installs the app and waits for the end of the import. */
async function importStore(store: TestStore) {
  const { domain, shop } = addShop(store);
  await openApp(domain);
  const status = await waitForEnd(domain);
  return { domain, shop, status, storeId: await shopifyDriver.findStoreId(database.url, domain) };
}

const listProductIds = async (storeId: string) => (await catalog.listProductIds(storeId)).sort();

// Each `it.concurrent` test has its own shop and waits most of the time, so they run together.
it.concurrent(
  "imports products, variants, prices, translations, metafields and collections",
  async () => {
    const shirt: TestProduct = {
      id: 1,
      title: "Shirt",
      description: "<p>Soft</p>",
      images: 2,
      option: { name: "Color", translations: { de: { name: "Farbe" } } },
      variants: [
        { value: "Red", price: 10.5, compareAt: 20, translations: { de: { name: "Rot" } } },
        { value: "Blue", price: 12 },
      ],
      metafields: {
        "custom.fabric": { value: "Wool", translations: { de: { value: "Wolle" } } },
        "custom.weight": { value: "250" },
        "custom.organic": { value: "true" },
      },
      translations: { de: { title: "Hemd", body_html: "<p>Weich</p>" } },
    };
    const store = newStore({
      definitions: [
        { key: "custom.fabric", type: "single_line_text_field", isPublic: true },
        { key: "custom.weight", type: "number_integer", isPublic: true },
        { key: "custom.organic", type: "boolean", isPublic: true },
      ],
      products: [shirt, { id: 2, title: "Gift", variants: [{ value: "Default Title", price: 5 }] }],
      collections: [
        { id: 1, title: "All", productIds: [2, 1], translations: { de: { title: "Alles" } } },
      ],
    });
    const { storeId, status } = await importStore(store);

    expect(status.products).toEqual({ imported: 2, skipped: 0 });
    expect(status.collections).toEqual({ imported: 1, skipped: 0 });
    const english = { locale: "en", market: britain };
    const german = { locale: "de", market: germany };
    expect(await catalog.readProduct(storeId, gid("Product", 1), english)).toEqual({
      id: gid("Product", 1),
      title: "Shirt",
      description: "<p>Soft</p>",
      variants: [
        {
          id: gid("ProductVariant", "10"),
          options: [{ name: "Color", value: "Red" }],
          price: { amount: 10.5, currency: "GBP" },
        },
        {
          id: gid("ProductVariant", "11"),
          options: [{ name: "Color", value: "Blue" }],
          price: { amount: 12, currency: "GBP" },
        },
      ],
      metafields: { "custom.fabric": "Wool", "custom.weight": 250, "custom.organic": true },
    });
    expect(await catalog.readProduct(storeId, gid("Product", 1), german)).toEqual({
      id: gid("Product", 1),
      title: "Hemd",
      description: "<p>Weich</p>",
      variants: [
        {
          id: gid("ProductVariant", "10"),
          options: [{ name: "Farbe", value: "Rot" }],
          price: { amount: 21, currency: "EUR" },
        },
        {
          id: gid("ProductVariant", "11"),
          // This value has no translation.
          options: [{ name: "Farbe", value: "Blue" }],
          price: { amount: 24, currency: "EUR" },
        },
      ],
      metafields: { "custom.fabric": "Wolle", "custom.weight": 250, "custom.organic": true },
    });
    // Shopify gives a product without options the option "Title" with the value "Default Title".
    expect(await catalog.readProduct(storeId, gid("Product", 2), english)).toMatchObject({
      variants: [{ options: [] }],
    });
    // The order in the collection is the order of the merchant.
    expect(await catalog.readCollection(storeId, gid("Collection", 1), german)).toEqual({
      id: gid("Collection", 1),
      title: "Alles",
      productIds: [gid("Product", 2), gid("Product", 1)],
    });
  },
  IMPORT_MS,
);

it.concurrent(
  "shows a product only where the Online Store shows it",
  async () => {
    const products: TestProduct[] = [
      { id: 1, title: "Everywhere" },
      { id: 2, title: "Not in Germany", notIn: [2] },
      { id: 3, title: "Draft", status: "DRAFT" },
      { id: 4, title: "Archived", status: "ARCHIVED" },
      { id: 5, title: "Unlisted", status: "UNLISTED" },
      { id: 6, title: "Only in shops", channels: ["pos"] },
      { id: 7, title: "On no channel", channels: [] },
    ];
    const collections = [
      { id: 1, title: "All", productIds: products.map(({ id }) => id) },
      { id: 2, title: "Hidden", productIds: [1], channels: [] },
    ];
    const { storeId, status } = await importStore(newStore({ products, collections }));

    expect(await listProductIds(storeId), "the merchant sees all products").toEqual(ids(products));
    expect(status.collections).toEqual({ imported: 1, skipped: 1 });
    const shown = async (market: string) => {
      const views = await Promise.all(
        ids(products).map((id) => catalog.readProduct(storeId, id, { locale: "en", market })),
      );
      return views.flatMap((view) => (view ? [view.title] : []));
    };
    expect(await shown(britain)).toEqual(["Everywhere", "Not in Germany"]);
    expect(await shown(germany)).toEqual(["Everywhere"]);
    expect(await shown(nowhere)).toEqual([]);
    const context = { locale: "en", market: germany };
    expect(await catalog.readCollection(storeId, gid("Collection", 1), context)).toMatchObject({
      productIds: [gid("Product", 1)],
    });
    expect(await catalog.readCollection(storeId, gid("Collection", 2), context)).toBeUndefined();
  },
  IMPORT_MS,
);

// This test reads the full database, so it runs alone.
it(
  "keeps private metafields out of the database, and secrets out of the log and the download",
  async () => {
    const { shop } = await importStore(
      newStore({
        definitions: [{ key: "custom.cost", type: "single_line_text_field", isPublic: false }],
        products: [
          { id: 1, title: "Lamp", metafields: { "custom.cost": { value: "secret-margin" } } },
        ],
      }),
    );
    const dump = await database.dump();
    expect(dump).toContain("Lamp");
    expect(dump).not.toContain("secret-margin");
    expect(shop.downloads.length).toBeGreaterThan(0);
    // The files are not on the server of Shopify, so the access token must not go there.
    const sent = JSON.stringify(shop.downloads.map(({ headers }) => headers));
    for (const secret of shopify.secrets) {
      expect(sent.includes(secret), "a secret is in a download request").toBe(false);
      expect(server.log.includes(secret), "a secret is in the log").toBe(false);
      if (!secret.startsWith("signature-")) {
        expect(dump.includes(secret), "a token is in the database").toBe(false);
      }
    }
    expect(server.log).not.toContain("Lamp");
  },
  IMPORT_MS,
);

/** The import must not ask Shopify for the same file two times. */
const expectOneOperationPerQuery = ({ operations }: FalseShop) =>
  expect(new Set(operations.map(({ query }) => query)).size).toBe(operations.length);

it.concurrent(
  "continues after a download that breaks",
  async () => {
    const { domain, shop } = addShop(newStore({ products: simpleProducts(3000) }));
    shop.fault = { after: 0.8, type: "close" };
    await openApp(domain);
    const { products } = await waitForEnd(domain);
    expect(products).toEqual({ imported: 3000, skipped: 0 });
    const storeId = await shopifyDriver.findStoreId(database.url, domain);
    expect(await listProductIds(storeId)).toEqual(ids(shop.store.products));
    expectOneOperationPerQuery(shop);
    expect(shop.downloads[1]?.start, "the second download starts again").toBeGreaterThan(0);
  },
  IMPORT_MS,
);

it.concurrent(
  "keeps the first products of a download that breaks early",
  async () => {
    const { domain, shop } = addShop(newStore({ products: simpleProducts(300) }));
    shop.fault = { after: 0.2, type: "close" };
    await openApp(domain);
    expect((await waitForEnd(domain)).products).toEqual({ imported: 300, skipped: 0 });
    expectOneOperationPerQuery(shop);
    expect(shop.downloads[1]?.start, "the second download starts again").toBeGreaterThan(0);
  },
  IMPORT_MS,
);

// This test stops the server, so it runs alone.
it(
  "continues after the server stops, with a crash or a new release",
  async () => {
    for (const end of ["crash", "stop"] as const) {
      const { domain, shop } = addShop(newStore({ products: simpleProducts(3000) }));
      shop.fault = { after: 0.8, type: "silence" };
      await openApp(domain);
      const storeId = await shopifyDriver.findStoreId(database.url, domain);
      await waitUntil(
        "the import saves a first part",
        async () => (await listProductIds(storeId)).length > 0,
      );
      const start = Date.now();
      const code = await server[end]();
      if (end === "stop") {
        expect(code, "the server stops without an error").toBe(0);
        // Docker kills a container after 10 seconds.
        expect(Date.now() - start).toBeLessThan(8000);
      }
      expect((await listProductIds(storeId)).length, "only a part is there").toBeLessThan(3000);

      await server.start();
      expect((await waitForEnd(domain)).products).toEqual({ imported: 3000, skipped: 0 });
      expect(await listProductIds(storeId)).toEqual(ids(shop.store.products));
      expectOneOperationPerQuery(shop);
    }
  },
  2 * IMPORT_MS,
);

it.concurrent(
  "tries again when Shopify is busy or cannot make the file",
  async () => {
    const { domain, shop } = addShop(newStore({ products: simpleProducts(5) }));
    shop.failures = 1;
    shop.refusals = ["THROTTLED", "THROTTLED"];
    await openApp(domain);
    expect((await waitForEnd(domain)).products).toEqual({ imported: 5, skipped: 0 });
    const storeId = await shopifyDriver.findStoreId(database.url, domain);
    expect(await listProductIds(storeId)).toEqual(ids(shop.store.products));
  },
  IMPORT_MS,
);

it.concurrent(
  "tells the merchant when Shopify does not permit the import, and starts again after the correction",
  async () => {
    const { domain, shop } = addShop(newStore({ products: simpleProducts(1) }));
    shop.hasBulkAccess = false;
    await openApp(domain);
    expect((await waitForEnd(domain, "failed")).reason).toBe("bulk_access_denied");
    shop.hasBulkAccess = true;
    await openApp(domain);
    expect((await waitForEnd(domain)).products.imported).toBe(1);
  },
  IMPORT_MS,
);

it.concurrent(
  "imports again after a new installation, and removes what is not on Shopify now",
  async () => {
    const store = () =>
      newStore({
        products: simpleProducts(3),
        collections: [1, 2].map((id) => ({ id, title: `Collection ${id}`, productIds: [1, 2, 3] })),
      });
    const { domain, shop, storeId } = await importStore(store());
    const other = await importStore(store());

    const { length } = shop.operations;
    await openApp(domain);
    expect((await readStatus(domain)).state, "a merchant opens the app each day").toBe("done");
    expect(shop.operations).toHaveLength(length);

    shop.store = newStore({
      products: [{ id: 1, title: "New title" }, ...simpleProducts(3).slice(2)],
      collections: [{ id: 1, title: "Collection 1", productIds: [3, 1] }],
    });
    expect((await server.uninstall(domain)).status).toBe(200);
    await openApp(domain);
    await waitForEnd(domain);
    const context = { locale: "en", market: britain };
    expect(await listProductIds(storeId)).toEqual([gid("Product", 1), gid("Product", 3)]);
    expect(await catalog.readProduct(storeId, gid("Product", 1), context)).toMatchObject({
      title: "New title",
    });
    expect(await catalog.readCollection(storeId, gid("Collection", 1), context)).toMatchObject({
      productIds: [gid("Product", 3), gid("Product", 1)],
    });
    expect(await catalog.readCollection(storeId, gid("Collection", 2), context)).toBeUndefined();

    // A different store has items with the same IDs.
    expect(await listProductIds(other.storeId)).toHaveLength(3);
    expect(await catalog.readProduct(other.storeId, gid("Product", 1), context)).toMatchObject({
      title: "Product 1",
    });
    expect(
      await catalog.readCollection(other.storeId, gid("Collection", 2), context),
    ).toBeDefined();
  },
  IMPORT_MS,
);

it.concurrent(
  "imports a store with text that PostgreSQL does not accept, and a store without products",
  async () => {
    const products = [
      { id: 1, title: "Zero \u0000 byte" },
      { id: 2, title: "Half \ud83d emoji" },
      { id: 3, title: "Good" },
    ];
    const { storeId } = await importStore(newStore({ products }));
    expect(await listProductIds(storeId)).toEqual(ids(products));

    const empty = await importStore(newStore());
    expect(empty.status.products).toEqual({ imported: 0, skipped: 0 });
  },
  IMPORT_MS,
);

/** PostgreSQL refuses a negative price. */
const refused = (product: TestProduct): TestProduct => ({
  ...product,
  variants: [{ value: "Red", price: -1 }],
});

it.concurrent(
  "does not remove many products because of a new fault in their data",
  async () => {
    const products = simpleProducts(100);
    const { domain, shop, storeId } = await importStore(newStore({ products }));
    const importAgain = async (state: ImportStatus["state"]) => {
      expect((await server.uninstall(domain)).status).toBe(200);
      await openApp(domain);
      return waitForEnd(domain, state);
    };

    // Shopify does not have product 100 now, and the database refuses almost all others.
    shop.store = newStore({ products: products.slice(0, 99).map((p, i) => (i ? refused(p) : p)) });
    expect(await importAgain("failed")).toMatchObject({
      reason: "unusable_file",
      products: { imported: 1, skipped: 98 },
    });
    expect(await listProductIds(storeId)).toEqual(ids(products));

    // One product that Primrow cannot save is not a reason to stop, and its old data is wrong.
    shop.store = newStore({ products: products.slice(0, 99).map((p, i) => (i ? p : refused(p))) });
    expect((await importAgain("done")).products).toEqual({ imported: 98, skipped: 1 });
    expect(await listProductIds(storeId)).toEqual(ids(products.slice(1, 99)));
  },
  2 * IMPORT_MS,
);

it.concurrent(
  "removes 1 % of the items that Primrow cannot save, but not more",
  async () => {
    const products = simpleProducts(201);
    const collections = [1, 2, 3].map((id) => ({ id, title: `Collection ${id}`, productIds: [1] }));
    // No collection of Shopify can break a rule of the database now, so this test adds a rule.
    await database.run(
      "alter table collection add constraint test check (title->>'en' <> 'Refused')",
    );
    const { domain, shop, storeId } = await importStore(newStore({ products, collections }));
    const importAgain = async (refusedProducts: number, refusedCollections: number) => {
      shop.store = newStore({
        products: products.slice(0, 200).map((p, i) => (i < refusedProducts ? refused(p) : p)),
        collections: collections.map((c, i) =>
          i < refusedCollections ? { ...c, title: "Refused" } : c,
        ),
      });
      expect((await server.uninstall(domain)).status).toBe(200);
      await openApp(domain);
    };
    const context = { locale: "en", market: britain };
    const hasCollection = async (id: number) =>
      (await catalog.readCollection(storeId, gid("Collection", id), context)) !== undefined;

    await importAgain(3, 0);
    expect(await waitForEnd(domain, "failed")).toMatchObject({ reason: "unusable_file" });
    expect(await listProductIds(storeId)).toEqual(ids(products));

    await importAgain(0, 2);
    expect(await waitForEnd(domain, "failed")).toMatchObject({
      reason: "unusable_file",
      collections: { imported: 1, skipped: 2 },
    });
    expect(await listProductIds(storeId)).toEqual(ids(products));
    expect(await Promise.all([1, 2, 3].map(hasCollection))).toEqual([true, true, true]);

    await importAgain(2, 1);
    expect(await waitForEnd(domain)).toMatchObject({
      products: { imported: 198, skipped: 2 },
      collections: { imported: 2, skipped: 1 },
    });
    expect(await listProductIds(storeId)).toEqual(ids(products.slice(2, 200)));
    expect(await Promise.all([1, 2, 3].map(hasCollection))).toEqual([false, true, true]);
  },
  2 * IMPORT_MS,
);

it.concurrent(
  "stops early when it cannot save the products of a large store",
  async () => {
    const products = simpleProducts(1200);
    const { domain, shop, storeId } = await importStore(newStore({ products }));
    const importAgain = async (refusedProducts: number) => {
      const changed = products.map((p, i) => (i < refusedProducts ? refused(p) : p));
      shop.store = newStore({ products: changed });
      expect((await server.uninstall(domain)).status).toBe(200);
      await openApp(domain);
    };
    await importAgain(1200);
    const { products: count, reason } = await waitForEnd(domain, "failed");
    expect(reason).toBe("unusable_file");
    // The database gets the products in groups of 500, and the search for each bad one is slow.
    expect(count).toEqual({ imported: 0, skipped: 500 });
    expect(await listProductIds(storeId)).toHaveLength(1200);

    // 1 % of the full file, but more than 1 % of the first group
    await importAgain(12);
    expect((await waitForEnd(domain)).products).toEqual({ imported: 1188, skipped: 12 });
  },
  2 * IMPORT_MS,
);

it.concurrent(
  "completes the first import of a store with many products that Primrow cannot save",
  async () => {
    const products = simpleProducts(6).map((p, i) => (i % 2 ? refused(p) : p));
    const { status, storeId } = await importStore(newStore({ products }));
    expect(status.products).toEqual({ imported: 3, skipped: 3 });
    expect(await listProductIds(storeId)).toHaveLength(3);
  },
  IMPORT_MS,
);

it("gives the status only to a merchant of the store", async () => {
  const response = await fetch(`${server.url}/shopify/import`);
  expect(response.status).toBe(401);
});
