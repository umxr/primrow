import { randomUUID } from "node:crypto";
import { createCatalog, migrate, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { execute } from "../../../tests/acceptance/shopify-graphql.ts";
import { gid, type TestStore, toRoot } from "../../../tests/acceptance/shopify-store.ts";
import { type Graphql, refusedQuery } from "./api.ts";
import { comparePrices, type PricePosition } from "./fixed-prices.ts";
import { migrations } from "./index.ts";
import { type Plan, readPlan } from "./plan.ts";

let database: TestDatabase;
let pool: Pool;
let shop: string;
let storeId: StoreId;
let runId: string;
let plan: Plan;
let store: TestStore;
/** Runs before each answer with a page of prices, and gets the number of the page. */
let onPage: (page: number) => Promise<void>;
let pages: number;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  await migrate(pool, migrations);
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

const graphql: Graphql = async <T>(query: string, variables: Record<string, unknown> = {}) => {
  const answer = await execute(query, variables, toRoot(store));
  if (query.includes("priceList(")) await onPage(++pages);
  return answer as T;
};

/** The fixed price of a product in market 1 and in market 2. */
type Prices = [first?: number | undefined, second?: number | undefined];
const setPrices = (prices: Map<number, Prices>) => {
  store = {
    ...store,
    products: [...prices].map(([id, [first, second]]) => ({
      id,
      title: `Product ${id}`,
      variants: [
        {
          value: "Default Title",
          price: 10,
          fixed: {
            ...(first && { 1: { price: first } }),
            ...(second && { 2: { price: second } }),
          },
        },
      ],
    })),
  };
};
const numbered = (count: number, prices: Prices) =>
  new Map(Array.from({ length: count }, (_, index) => [index + 1, prices]));

beforeEach(async () => {
  pages = 0;
  onPage = async () => {};
  store = {
    locales: [{ locale: "en", published: true }],
    markets: [
      { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
      { id: 2, countries: ["CA"], currency: "CAD", rate: 2 },
    ],
    definitions: [],
    products: [],
    collections: [],
  };
  plan = await readPlan(graphql, () => {});
  shop = `${randomUUID()}.myshopify.com`;
  runId = randomUUID();
  storeId = await createCatalog(pool).createStore({ defaultLocale: "en" });
  await pool.query("insert into shopify_shop (domain, store_id) values ($1, $2)", [shop, storeId]);
  await pool.query(
    `insert into shopify_import (shop, client_id, run_id, started_at, attempts, state, plan,
       reads_since, compare_since)
     values ($1, 'app', $2, now(), 0, '{"step": "done"}', $3, now(), now())`,
    [shop, runId, plan],
  );
});

const readRow = async () => {
  const { rows } = await pool.query<{
    pricePosition: PricePosition | null;
    isImporting: boolean;
  }>(
    `select price_position as "pricePosition", next_attempt_at is not null as "isImporting"
     from shopify_import where shop = $1`,
    [shop],
  );
  return rows[0] as (typeof rows)[number];
};
async function compare() {
  const { pricePosition } = await readRow();
  const comparison = { shop, clientId: "app", runId, storeId, plan, pricePosition };
  await comparePrices(graphql, pool, comparison, () => {});
}
/** Gives the marked products, and removes the marks. */
async function takeMarks() {
  const { rows } = await pool.query<{ id: string }>(
    "delete from shopify_change where shop = $1 returning item_id as id",
    [shop],
  );
  return rows.map(({ id }) => Number(id.split("/").at(-1))).toSorted((a, b) => a - b);
}
/** The end of the import that the first pass starts. */
const endImport = () =>
  pool.query("update shopify_import set next_attempt_at = null, run_id = $2 where shop = $1", [
    shop,
    runId,
  ]);
async function doFirstPass() {
  await compare();
  await endImport();
  pages = 0;
}

it("marks nothing in the first pass, and then imports one time", async () => {
  setPrices(numbered(600, [15, 25]));
  await compare();
  expect(await takeMarks()).toEqual([]);
  expect((await readRow()).isImporting).toBe(true);
  await endImport();
  await compare();
  expect(await takeMarks()).toEqual([]);
  expect((await readRow()).isImporting).toBe(false);
});

it("imports when all prices are gone at the first pass, because the catalog can have them", async () => {
  await compare();
  expect((await readRow()).isImporting).toBe(true);
  await endImport();
  setPrices(new Map([[1, [15]]]));
  await compare();
  expect(await takeMarks()).toEqual([1]);
});

it("finds each difference, also at the limits of the pages", async () => {
  const prices = numbered(600, [15, 25]);
  setPrices(prices);
  await doFirstPass();
  // The first page ends with product 250, and the second one with product 500.
  for (const id of [1, 250, 251, 500, 600]) prices.delete(id);
  prices.set(249, [16, 25]).set(300, [15, undefined]).set(601, [15]).set(10, [15.0, 25.5]);
  setPrices(prices);
  await compare();
  expect(await takeMarks()).toEqual([1, 10, 249, 250, 251, 300, 500, 600, 601]);
  await compare();
  expect(await takeMarks()).toEqual([]);
  setPrices(new Map());
  await compare();
  expect(await takeMarks()).toHaveLength(prices.size);
});

it("finds a new and a removed compare-at price", async () => {
  setPrices(new Map([[1, [15]]]));
  await doFirstPass();
  const { products } = store;
  const [product] = products;
  const reduced = { value: "Default Title", price: 10, fixed: { 1: { price: 15, compareAt: 20 } } };
  if (product) store = { ...store, products: [{ ...product, variants: [reduced] }] };
  await compare();
  expect(await takeMarks()).toEqual([1]);
  store = { ...store, products };
  await compare();
  expect(await takeMarks()).toEqual([1]);
});

it("continues after the last complete page when Shopify refuses one", async () => {
  const prices = numbered(1100, [15]);
  setPrices(prices);
  await doFirstPass();
  setPrices(new Map(prices).set(10, [16]).set(1100, [16]));
  onPage = async (page) => {
    if (page === 3) throw refusedQuery(["THROTTLED"]);
  };
  await expect(compare()).rejects.toThrow("THROTTLED");
  expect(await takeMarks()).toEqual([10]);
  onPage = async () => {};
  pages = 0;
  await compare();
  expect(await takeMarks()).toEqual([1100]);
  // Three pages of the first market remained, and the second market has one empty page.
  expect(pages).toBe(4);
});

it("makes one import from a large change", async () => {
  setPrices(numbered(3000, [15]));
  await doFirstPass();
  setPrices(numbered(3000, [16]));
  await compare();
  expect(await takeMarks(), "more marks also start an import").toHaveLength(1000);
  expect((await readRow()).isImporting).toBe(true);
  await endImport();
  await compare();
  expect(await takeMarks()).toEqual([]);
  expect((await readRow()).isImporting).toBe(false);
});

it("saves nothing after a new import started", async () => {
  const prices = numbered(600, [15]);
  setPrices(prices);
  await doFirstPass();
  setPrices(new Map(prices).set(10, [16]).set(600, [16]));
  onPage = async (page) => {
    if (page !== 2) return;
    await pool.query("update shopify_import set next_attempt_at = now() where shop = $1", [shop]);
  };
  await compare();
  expect(pages).toBe(2);
  expect(await takeMarks()).toEqual([10]);
  await endImport();
  onPage = async () => {};
  await compare();
  expect(await takeMarks()).toEqual([600]);
});

it("saves nothing after a new import started and completed", async () => {
  setPrices(numbered(1, [15]));
  await doFirstPass();
  setPrices(numbered(1, [16]));
  onPage = async () => {
    await pool.query("update shopify_import set run_id = gen_random_uuid() where shop = $1", [
      shop,
    ]);
  };
  await compare();
  expect(await takeMarks()).toEqual([]);
});

it("does not save an old page after a different comparison", async () => {
  setPrices(numbered(600, [15]));
  await doFirstPass();
  const { promise, resolve: release } = Promise.withResolvers<void>();
  onPage = async (page) => {
    if (page === 1) await promise;
  };
  const slow = compare();
  await vi.waitUntil(() => pages === 1);
  setPrices(numbered(600, [16]));
  onPage = async (page) => {
    if (page === 3) throw refusedQuery(["THROTTLED"]);
  };
  await expect(compare()).rejects.toThrow("THROTTLED");
  release();
  await slow;
  expect(await takeMarks()).toHaveLength(250);
  const { rows } = await pool.query(
    "select distinct amount::float from shopify_fixed_price where shop = $1 and variant_id <= 2500",
    [shop],
  );
  expect(rows).toEqual([{ amount: 16 }]);
});

it("reads the active lists in each order that Shopify gives", async () => {
  plan = {
    ...plan,
    priceLists: plan.priceLists.toReversed(),
  };
  const prices = numbered(300, [15, 25]);
  setPrices(prices);
  await doFirstPass();
  setPrices(new Map(prices).set(10, [16, 25]).set(300, [15, 26]));
  await compare();
  expect(await takeMarks()).toEqual([10, 300]);

  plan = {
    ...plan,
    priceLists: plan.priceLists.map((list) => ({
      ...list,
      catalog: { status: list.id === gid("PriceList", 1) ? "ACTIVE" : "DRAFT" },
    })),
  };
  setPrices(prices);
  await compare();
  expect(await takeMarks()).toEqual([10]);
});

it("does not lose a change when two comparisons operate at the same time", async () => {
  const prices = numbered(900, [15]);
  setPrices(prices);
  await doFirstPass();
  setPrices(new Map(prices).set(10, [16]).set(260, [16]).set(900, [16]));
  await Promise.all([compare(), compare()]);
  await compare();
  await compare();
  expect(await takeMarks()).toEqual([10, 260, 900]);
});

it("forgets the prices of a list that is gone", async () => {
  setPrices(numbered(300, [15, 25]));
  await doFirstPass();
  const [first, second] = plan.priceLists;
  if (!first || !second) throw new Error("The shop has no price lists");
  // The position can be in the list that goes away.
  onPage = async (page) => {
    if (page === 4) throw refusedQuery(["THROTTLED"]);
  };
  await expect(compare()).rejects.toThrow();
  onPage = async () => {};
  plan = { ...plan, priceLists: [first] };
  await compare();
  await compare();
  const { rows } = await pool.query(
    "select distinct price_list_id as id from shopify_fixed_price where shop = $1",
    [shop],
  );
  expect(rows).toEqual([{ id: gid("PriceList", 1) }]);
});
