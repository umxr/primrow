// UMA-331: the catalog follows the fixed market prices, for which Shopify sends no webhook.
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Catalog, CatalogDriver } from "./catalog-driver.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import type { ComparisonDriver } from "./shopify-changes.test.ts";
import type { ShopifyDriver } from "./shopify-import.test.ts";
import { type FalseShop, type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct, type TestStore, type TestVariant } from "./shopify-store.ts";

const TEST_MS = 120_000;
/** The limit from a comparison to the catalog, also when the comparison needs an import. */
const LIMIT_MS = 30_000;
/**
 * A page of 250 prices costs 36 points. The smallest plan of Shopify gives 30,000 points between two
 * comparisons, so this is less than 10 % of them.
 */
const MAX_PRICES_OF_COMPARISON = 20_000;
const CANADA = 2;

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let catalog: Catalog;
let shopifyDriver: ShopifyDriver & ComparisonDriver;

async function load<T>(path: string): Promise<T> {
  const file = new URL(`../../packages/${path}/src/acceptance-driver.ts`, import.meta.url);
  if (!existsSync(file)) throw new Error(`The part does not exist: no packages/${path}`);
  return (await import(file.href)).driver;
}

beforeAll(async () => {
  [database, shopify] = await Promise.all([startPostgres(), startFalseShopify()]);
  server = await createPrimrowServer(database.url, shopify.url);
  await server.start();
  shopifyDriver = await load<ShopifyDriver & ComparisonDriver>("shopify");
  catalog = await (await load<CatalogDriver>("core")).open(database.url);
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([catalog?.close(), server?.crash(), shopify?.close()]);
  await database?.stop();
});

const waitUntil = (description: string, isTrue: () => Promise<boolean>, timeout = LIMIT_MS) =>
  expect
    .poll(() => isTrue().catch(() => false), { timeout, interval: 50, message: description })
    .toBe(true);

type Fixed = TestVariant["fixed"];
const toProduct = (id: number, fixed: Fixed[]): TestProduct => ({
  id,
  title: `Product ${id}`,
  option: { name: "Size" },
  variants: fixed.map((prices, index) => ({
    value: `Size ${index}`,
    price: 10,
    ...(prices && { fixed: prices }),
  })),
});
const newStore = (products: TestProduct[]): TestStore => ({
  locales: [{ locale: "en", published: true }],
  markets: [
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: CANADA, countries: ["CA"], currency: "CAD", rate: 2 },
  ],
  definitions: [],
  products,
  collections: [],
});

let shopCount = 0;
/** Starts the first import, and does not wait for it. */
async function installShop(store: TestStore, changes: Partial<FalseShop> = {}) {
  const domain = `prices-${++shopCount}.myshopify.com`;
  const shop = Object.assign(shopify.addShop(domain, store), changes);
  expect((await server.openApp(domain)).status).toBe(200);

  const waitForImport = () =>
    waitUntil(
      "the import is done",
      async () => {
        const status = (await (await server.readImport(domain)).json()) as { state: string };
        return status.state === "done";
      },
      60_000,
    );
  const compare = () => shopifyDriver.requestComparison(database.url, domain, "recent");
  /** After this, the catalog knows all prices, and no work for them remains. */
  async function settle() {
    let before: number;
    do {
      before = shop.operations.length;
      await compare();
      await sleep(2000);
      await waitForImport();
    } while (shop.operations.length > before);
  }
  /** Gives the price of each variant in Canada, as "15 CAD". */
  async function readPrices(id: number) {
    const storeId = await shopifyDriver.findStoreId(database.url, domain);
    const context = { locale: "en", market: gid("Market", CANADA) };
    const product = await catalog.readProduct(storeId, gid("Product", id), context);
    return product?.variants.map(({ price }) => `${price?.amount} ${price?.currency}`).join(", ");
  }
  const waitForPrices = (id: number, prices: string, timeout?: number) =>
    waitUntil(
      `product ${id} has ${prices}`,
      async () => (await readPrices(id)) === prices,
      timeout,
    );
  /** As the real Shopify: no webhook, and no new time of the last change. */
  function setFixed(id: number, fixed: Fixed[]) {
    const { store } = shop;
    const product = toProduct(id, fixed);
    shop.store = {
      ...store,
      products: store.products.map((each) => (each.id === id ? product : each)),
    };
  }
  return { shop, waitForImport, compare, settle, readPrices, waitForPrices, setFixed };
}

const inCanada = (price: number): Fixed => ({ [CANADA]: { price } });

it("follows new, changed and removed fixed prices", { timeout: TEST_MS }, async () => {
  const merchant = await installShop(
    newStore([
      toProduct(1, [inCanada(15), undefined]),
      toProduct(2, [undefined]),
      toProduct(3, [inCanada(33)]),
      toProduct(4, [undefined]),
    ]),
  );
  await merchant.waitForImport();
  expect(await merchant.readPrices(1)).toBe("15 CAD, 20 CAD");
  await merchant.settle();

  const { length } = merchant.shop.operations;
  merchant.setFixed(1, [inCanada(16), undefined]);
  await merchant.compare();
  await merchant.waitForPrices(1, "16 CAD, 20 CAD");

  // The number of fixed prices stays the same.
  merchant.setFixed(3, [undefined]);
  merchant.setFixed(4, [inCanada(44)]);
  await merchant.compare();
  await merchant.waitForPrices(3, "20 CAD");
  await merchant.waitForPrices(4, "44 CAD");

  // One more, and then none.
  merchant.setFixed(1, [inCanada(16), inCanada(17)]);
  await merchant.compare();
  await merchant.waitForPrices(1, "16 CAD, 17 CAD");
  for (const id of [1, 2, 3, 4]) {
    merchant.setFixed(id, id === 1 ? [undefined, undefined] : [undefined]);
  }
  await merchant.compare();
  await merchant.waitForPrices(1, "20 CAD, 20 CAD");
  await merchant.waitForPrices(4, "20 CAD");
  expect(merchant.shop.operations.length, "a few prices do not need an import").toBe(length);
});

it("finds a price that changed during the first import", { timeout: TEST_MS }, async () => {
  const merchant = await installShop(newStore([toProduct(1, [inCanada(15)])]), { isHeld: true });
  await waitUntil("the file is ready", async () => merchant.shop.operations.length > 0);
  merchant.setFixed(1, [inCanada(16)]);
  merchant.shop.isHeld = false;
  await merchant.waitForImport();
  await merchant.compare();
  await merchant.waitForPrices(1, "16 CAD");
});

it("shares the prices of a large shop between the comparisons", { timeout: TEST_MS }, async () => {
  const count = 6000;
  const variants = Array.from({ length: 5 }, () => inCanada(15));
  const merchant = await installShop(
    newStore(Array.from({ length: count }, (_, index) => toProduct(index + 1, variants))),
  );
  await merchant.waitForImport();

  /** Gives the number of prices that one comparison asked for. */
  async function compareOnce() {
    const { pricePages } = merchant.shop;
    const start = pricePages.length;
    await merchant.compare();
    let end: number;
    do {
      end = pricePages.length;
      await sleep(1000);
    } while (pricePages.length === start || pricePages.length > end);
    await merchant.waitForImport();
    return pricePages.slice(start).reduce((sum, first) => sum + first, 0);
  }

  // Shopify has 30,000 fixed prices, so some comparisons are necessary for all of them.
  for (let index = 0; index < 3; index++) {
    expect(await compareOnce()).toBeLessThanOrEqual(MAX_PRICES_OF_COMPARISON);
  }
  const { length } = merchant.shop.operations;
  expect(length, "the first look at the prices does not start many imports").toBeLessThan(6);

  // The server continues after the prices that it knows, also after a crash.
  merchant.setFixed(count, [...variants.slice(1), inCanada(99)]);
  await compareOnce();
  await server.crash();
  await server.start();
  await compareOnce();
  await compareOnce();
  await merchant.waitForPrices(count, "15 CAD, 15 CAD, 15 CAD, 15 CAD, 99 CAD");
  expect(merchant.shop.operations.length, "one price does not need an import").toBe(length);
});
