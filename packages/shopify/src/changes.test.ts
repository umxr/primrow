import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createCatalog, inTransaction, migrate, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { execute } from "../../../tests/acceptance/shopify-graphql.ts";
import {
  gid,
  type TestProduct,
  type TestStore,
  toRoot,
} from "../../../tests/acceptance/shopify-store.ts";
import { type Graphql, refusedQuery, ShopifyError } from "./api.ts";
import { markChange, markFound, markMoved, runChanges } from "./changes.ts";
import { runComparisons } from "./compare.ts";
import { queueRegularImports } from "./import-queue.ts";
import { type Installation, migrations, readShopStates } from "./index.ts";
import { inPixelTurn } from "./pixel.ts";
import { type Plan, readPlan } from "./plan.ts";

const clientId = "app";
let database: TestDatabase;
let pool: Pool;
let log: string[];
let stops: (() => Promise<void>)[];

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
beforeEach(() => {
  log = [];
  stops = [];
});
afterEach(async () => {
  await Promise.all(stops.map((stop) => stop()));
  await pool.query("delete from store");
});

/** Each test decides when and how Shopify answers. */
class TestShop {
  readonly domain = `${randomUUID()}.myshopify.com`;
  readonly context = { locale: "en", market: gid("Market", 1) };
  store: TestStore = {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [],
    collections: [],
  };
  plan!: Plan;
  storeId!: StoreId;
  catalog!: ReturnType<ReturnType<typeof createCatalog>["forStore"]>;
  /** The ID of each item that a server read, in the order of the requests. */
  reads: string[] = [];
  /** The client ID of each app registration that a server used. */
  users = new Set<string>();
  /** Changes the answer to a read. It gets the answer that Shopify has at the time of the request. */
  answer = async (answer: unknown, _id: string): Promise<unknown> => answer;

  graphql: Graphql = async <T>(query: string, variables: Record<string, unknown> = {}) => {
    const answer = await execute(query, variables, toRoot(this.store));
    const id = variables.id as string | undefined;
    if (!id || id.includes("PriceList")) return answer as T;
    this.reads.push(id);
    return (await this.answer(answer, id)) as T;
  };

  /** Installs the app, as after the first import. */
  async install() {
    this.plan = await readPlan(this.graphql, () => {});
    const catalog = createCatalog(pool);
    const storeId = await catalog.createStore({ defaultLocale: "en" });
    this.storeId = storeId;
    this.catalog = catalog.forStore(storeId);
    await this.catalog.saveMarkets(this.plan.markets);
    await pool.query("insert into shopify_shop (domain, store_id) values ($1, $2)", [
      this.domain,
      storeId,
    ]);
    await pool.query(
      `insert into shopify_installation (shop, client_id, tokens, access_expires_at, scopes,
         scopes_at, confirmed_at)
       values ($1, $2, '', now(), '{}', now(), now())`,
      [this.domain, clientId],
    );
    await pool.query(
      `insert into shopify_import (shop, client_id, run_id, started_at, attempts, state, plan,
         reads_since, compare_since, price_position)
       values ($1, $2, gen_random_uuid(), clock_timestamp(), 0, '{"step": "done"}', $3,
         clock_timestamp(), clock_timestamp(), $4)`,
      // The first pass of the prices is complete, because it starts an import.
      [
        this.domain,
        clientId,
        this.plan,
        { priceListId: "", after: null, variantId: "0", needsImport: false },
      ],
    );
    return this;
  }

  setProduct(id: number, title: string, changes: Partial<TestProduct> = {}) {
    const others = this.store.products.filter((product) => product.id !== id);
    const product = { id, title, updatedAt: new Date(), ...changes };
    this.store = { ...this.store, products: [...others, product] };
  }

  mark(id: unknown = 1, topic = "products/update", app = clientId) {
    return markChange(pool, {
      topic,
      clientId: app,
      shop: this.domain,
      shopId: undefined,
      triggeredAt: new Date(),
      payload: { id },
    });
  }

  titleOf = async (id = 1) =>
    (await this.catalog.readProductForShopper(gid("Product", id), this.context))?.title;

  async changes() {
    const { rows } = await pool.query<{
      id: string;
      isDue: boolean;
      isClaimed: boolean;
      attempts: number;
    }>(
      `select item_id as id, due_at is not null as "isDue", claimed_until is not null as "isClaimed",
         attempts
       from shopify_change where shop = $1 order by item_id`,
      [this.domain],
    );
    return rows;
  }
  areAllDone = async () => (await this.changes()).every(({ isDue }) => !isDue);
}

const waitUntil = (isTrue: () => boolean | Promise<boolean>, timeout = 10_000) =>
  vi.waitUntil(isTrue, { timeout, interval: 20 });

/** Starts one server process with its own connections. */
function startServer(shops: TestShop[], run: typeof runComparisons = startChanges) {
  const pool = new Pool({ connectionString: database.url });
  const controller = new AbortController();
  const connectApi = ({ shop, clientId }: Installation, signal: AbortSignal): Graphql => {
    const { graphql, users } = shops.find(({ domain }) => domain === shop) as TestShop;
    users.add(clientId);
    return (query, variables) => {
      const { promise, reject } = Promise.withResolvers<never>();
      const stop = () => reject(new ShopifyError("Shopify did not answer: AbortError"));
      signal.addEventListener("abort", stop, { once: true });
      return Promise.race([graphql(query, variables), promise]) as Promise<never>;
    };
  };
  const running = run(
    { signal: controller.signal, log: (message) => log.push(message) },
    pool,
    connectApi,
  );
  const stop = async () => {
    controller.abort();
    await running;
    if (!pool.ended) await pool.end();
  };
  stops.push(stop);
  return stop;
}
const startChanges: typeof runComparisons = (options, pool, connectApi) =>
  runChanges(options, pool, createCatalog(pool), connectApi);

/** Holds the first read of each item. `release` gives the answer from the time of the request. */
function holdFirstRead(shop: TestShop) {
  const { promise, resolve: release } = Promise.withResolvers<void>();
  const seen = new Set<string>();
  shop.answer = async (answer, id) => {
    const isFirst = !seen.has(id);
    seen.add(id);
    if (isFirst) await promise;
    return answer;
  };
  return release;
}

it("reads each item one time when two servers run", async () => {
  const shop = await new TestShop().install();
  const ids = Array.from({ length: 60 }, (_, index) => index + 1);
  for (const id of ids) shop.setProduct(id, `Lamp ${id}`);
  await Promise.all(ids.flatMap((id) => [shop.mark(id), shop.mark(id)]));
  shop.answer = async (answer) => {
    await sleep(20);
    return answer;
  };
  startServer([shop]);
  startServer([shop]);
  await waitUntil(shop.areAllDone);
  expect(await shop.catalog.listProductIds()).toHaveLength(60);
  expect(shop.reads.toSorted()).toEqual(ids.map((id) => gid("Product", id)).toSorted());
});

it("reads an item again when a webhook arrives during the read, but not two times at once", async () => {
  const shop = await new TestShop().install();
  const release = holdFirstRead(shop);
  shop.setProduct(1, "Old");
  await shop.mark();
  startServer([shop]);
  await waitUntil(() => shop.reads.length === 1);
  shop.setProduct(1, "New");
  await shop.mark();
  await sleep(1200);
  expect(shop.reads).toHaveLength(1);
  release();
  await waitUntil(shop.areAllDone);
  expect(shop.reads).toHaveLength(2);
  expect(await shop.titleOf()).toBe("New");
});

it("never replaces a newer read with an older one", async () => {
  const shop = await new TestShop().install();
  const release = holdFirstRead(shop);
  shop.setProduct(1, "Old");
  await shop.mark();
  startServer([shop]);
  await waitUntil(() => shop.reads.length === 1);
  // As after a long pause of the process: a different server can take the item.
  await pool.query("update shopify_change set claimed_until = null");
  shop.setProduct(1, "New");
  startServer([shop]);
  await waitUntil(async () => (await shop.titleOf()) === "New");
  release();
  await sleep(500);
  expect(await shop.titleOf()).toBe("New");
  expect(await shop.changes()).toMatchObject([{ isDue: false }]);
});

it.each([
  ["a new bulk query started", "reads_since = clock_timestamp()"],
  ["a new import started, which has no bulk query yet", "started_at = clock_timestamp()"],
  ["the settings of the shop changed", `plan = jsonb_set(plan, '{priceLists}', '[{}]')`],
])("does not save a read from before %s, and reads again", async (_, change) => {
  const shop = await new TestShop().install();
  const release = holdFirstRead(shop);
  shop.setProduct(1, "Old");
  await shop.mark();
  startServer([shop]);
  await waitUntil(() => shop.reads.length === 1);
  await pool.query(`update shopify_import set ${change} where shop = $1`, [shop.domain]);
  shop.setProduct(1, "New");
  release();
  await waitUntil(async () => (await shop.titleOf()) !== undefined);
  expect(await shop.titleOf()).toBe("New");
  expect(shop.reads).toHaveLength(2);
});

it("does not let a shop with many slow items delay a different shop", async () => {
  const [busy, small] = [await new TestShop().install(), await new TestShop().install()];
  const release = holdFirstRead(busy);
  await Promise.all(Array.from({ length: 50 }, (_, index) => busy.mark(index + 1)));
  startServer([busy, small]);
  await waitUntil(() => busy.reads.length > 0);
  small.setProduct(1, "Lamp");
  await small.mark();
  await waitUntil(async () => (await small.titleOf()) === "Lamp", 3000);
  expect(busy.reads).toHaveLength(5);
  release();
});

it("leaves places for products while the collections of many shops are slow", async () => {
  const busy = await Promise.all(Array.from({ length: 7 }, () => new TestShop().install()));
  const small = await new TestShop().install();
  const releases = busy.map(holdFirstRead);
  await Promise.all(
    busy.flatMap((shop) => [1, 2, 3, 4, 5].map((id) => shop.mark(id, "collections/update"))),
  );
  startServer([...busy, small]);
  await waitUntil(() => busy.flatMap(({ reads }) => reads).length >= 15);
  for (const [index, shop] of [small, ...busy].entries()) {
    // Only the collections wait.
    shop.answer = async (answer) => answer;
    shop.setProduct(1, `Lamp ${index}`);
    await shop.mark();
    await waitUntil(async () => (await shop.titleOf()) === `Lamp ${index}`, 3000);
  }
  const collections = busy.map(({ reads }) => reads.filter((id) => id.includes("/Collection/")));
  expect(collections.flat()).toHaveLength(15);
  expect(Math.max(...collections.map(({ length }) => length))).toBeLessThanOrEqual(3);
  expect(Math.min(...collections.map(({ length }) => length))).toBeGreaterThan(0);
  for (const release of releases) release();
  await waitUntil(async () =>
    (await Promise.all(busy.map((shop) => shop.areAllDone()))).every(Boolean),
  );
});

it("reads a product also when the newer changes of its shop are collections that must wait", async () => {
  const busy = await Promise.all(Array.from({ length: 5 }, () => new TestShop().install()));
  const shop = await new TestShop().install();
  const releases = [...busy, shop].map(holdFirstRead);
  await Promise.all(
    busy.flatMap((one) => [1, 2, 3].map((id) => one.mark(id, "collections/update"))),
  );
  await Promise.all([1, 2, 3].map((id) => shop.mark(id)));
  startServer([...busy, shop]);
  await waitUntil(() => [...busy, shop].flatMap(({ reads }) => reads).length === 18);
  // Two places of the shop are free, and all places for collections are full.
  await pool.query(
    `insert into shopify_change (shop, item_id, marked_at)
     select $1, 'gid://shopify/' || item, clock_timestamp() + number * interval '1 millisecond'
     from unnest(array['Product/4', 'Collection/1', 'Collection/2', 'Collection/3'])
       with ordinality as due (item, number)`,
    [shop.domain],
  );
  await waitUntil(() => shop.reads.includes(gid("Product", 4)), 3000);
  expect(shop.reads.filter((id) => id.includes("/Collection/"))).toEqual([]);
  for (const release of releases) release();
  await waitUntil(shop.areAllDone);
});

it("keeps a place for a collection until its turn comes", async () => {
  const busy = await Promise.all(Array.from({ length: 5 }, () => new TestShop().install()));
  const shop = await new TestShop().install();
  // Each read waits until the test ends it.
  const ends = new Map<string, () => void>();
  for (const one of [...busy, shop]) {
    one.answer = async (answer, id) => {
      await new Promise<void>((resolve) => ends.set(`${one.domain} ${id}`, resolve));
      return answer;
    };
  }
  const endOne = (one: TestShop, type: string) => {
    const key = [...ends.keys()].find((key) =>
      key.startsWith(`${one.domain} gid://shopify/${type}/`),
    );
    ends.get(key as string)?.();
    ends.delete(key as string);
  };
  await Promise.all(
    busy.flatMap((one) => [1, 2, 3, 4].map((id) => one.mark(id, "collections/update"))),
  );
  await Promise.all(Array.from({ length: 20 }, (_, index) => shop.mark(index + 1)));
  startServer([...busy, shop]);
  await waitUntil(() => ends.size === 20);
  await shop.mark(1, "collections/update");
  // The place of the product stays free, because all places for collections are full.
  endOne(shop, "Product");
  await sleep(1200);
  expect(shop.reads).toHaveLength(5);
  endOne(busy[0] as TestShop, "Collection");
  await waitUntil(() => shop.reads.includes(gid("Collection", 1)), 3000);
});

it("gives a collection its turn also when its shop has many changed products", async () => {
  // A collection needs more time than a product, and the reads do not end at the same moment.
  let count = 0;
  const slowly = async (answer: unknown, id: string) => {
    await sleep(id.includes("/Collection/") ? 500 + ((++count * 37) % 200) : 60);
    return answer;
  };
  const busy = await Promise.all(Array.from({ length: 5 }, () => new TestShop().install()));
  const shop = await new TestShop().install();
  for (const one of [...busy, shop]) one.answer = slowly;
  await Promise.all(
    busy.flatMap((one) =>
      Array.from({ length: 80 }, (_, index) => one.mark(index + 1, "collections/update")),
    ),
  );
  await Promise.all(Array.from({ length: 900 }, (_, index) => shop.mark(index + 1)));
  startServer([...busy, shop]);
  await waitUntil(() => shop.reads.length > 10);
  await shop.mark(1, "collections/update");
  await waitUntil(() => shop.reads.includes(gid("Collection", 1)), 3000);
  for (const one of [...busy, shop])
    expect(await one.areAllDone(), "all queues are full").toBe(false);
}, 20_000);

it("gives an item back when the server stops", async () => {
  const shop = await new TestShop().install();
  holdFirstRead(shop);
  await shop.mark();
  const stop = startServer([shop]);
  await waitUntil(() => shop.reads.length === 1);
  await stop();
  expect(await shop.changes()).toMatchObject([{ isDue: true, isClaimed: false, attempts: 0 }]);
});

it("keeps an item for a long read, and lets a different server take it after a crash", async () => {
  const shop = await new TestShop().install();
  const release = holdFirstRead(shop);
  shop.setProduct(1, "Lamp");
  shop.setProduct(2, "Chair");
  await shop.mark(1);
  startServer([shop]);
  await waitUntil(() => shop.reads.length === 1);
  // A server that crashed had this item.
  await shop.mark(2);
  await pool.query(
    "update shopify_change set claimed_until = now() + interval '5 seconds' where item_id = $1",
    [gid("Product", 2)],
  );
  startServer([shop]);
  await sleep(2000);
  expect(shop.reads).toEqual([gid("Product", 1)]);
  await sleep(4500);
  expect(shop.reads).toEqual([1, 2].map((id) => gid("Product", id)));
  release();
  await waitUntil(shop.areAllDone);
  expect(shop.reads).toHaveLength(2);
}, 20_000);

it("tries again after an error, but not without an end", async () => {
  const shop = await new TestShop().install();
  shop.setProduct(1, "Lamp");
  shop.answer = () => Promise.reject(new ShopifyError("Shopify refused a query with 500", 500));
  await shop.mark();
  startServer([shop]);
  let isDue = true;
  while (isDue) {
    // The test does not wait for the pauses, which become longer.
    await pool.query("update shopify_change set due_at = now() where due_at is not null");
    await sleep(20);
    isDue = !(await shop.areAllDone());
  }
  expect(shop.reads).toHaveLength(12);
  // The server writes the log after the change in the database.
  await waitUntil(() => log.length > 0);
  expect(log).toHaveLength(1);
  expect(log[0]).toContain(gid("Product", 1));

  shop.answer = async (answer) => answer;
  await shop.mark();
  await waitUntil(async () => (await shop.titleOf()) === "Lamp");
}, 20_000);

/** Makes the changes of a shop older, as if all their times were some minutes earlier. */
const passTime = ({ domain }: TestShop, minutes: number) =>
  pool.query(
    `update shopify_change set unread_since = unread_since - $2 * interval '1 minute',
       marked_at = marked_at - $2 * interval '1 minute',
       due_at = due_at - $2 * interval '1 minute'
     where shop = $1`,
    [domain, minutes],
  );
async function stateOf({ domain }: TestShop) {
  const states = [...(await readShopStates(pool)).values()];
  return states.find((state) => state.domain === domain);
}

it("finds a busy product that nobody can read, and no other busy product", async () => {
  const [bad, good] = await Promise.all([new TestShop().install(), new TestShop().install()]);
  for (const shop of [bad, good]) shop.setProduct(1, "Lamp");
  bad.answer = () => Promise.reject(new ShopifyError("Shopify refused a query with 500", 500));
  startServer([bad, good]);
  // The stock of both products changes each 5 minutes.
  for (let webhook = 0; webhook < 3; webhook++) {
    for (const shop of [bad, good]) {
      const { length } = shop.reads;
      await shop.mark();
      await waitUntil(() => shop.reads.length > length);
      if (shop === good) await waitUntil(shop.areAllDone);
      await passTime(shop, 5);
    }
  }
  expect(await stateOf(bad)).toMatchObject({ problem: { code: "changes_late" } });
  expect((await stateOf(bad))?.oldestChange).toBeCloseTo(15 * 60, -2);
  await good.mark();
  expect((await stateOf(good))?.oldestChange ?? 0).toBeLessThan(60);

  bad.answer = async (answer) => answer;
  await bad.mark();
  await waitUntil(bad.areAllDone);
  expect(await stateOf(bad)).toMatchObject({ oldestChange: null });
}, 30_000);

it("finds a busy collection that nobody can read", async () => {
  const shop = await new TestShop().install();
  shop.answer = () => Promise.reject(new ShopifyError("Shopify refused a query with 500", 500));
  startServer([shop]);
  // A change of one of its products also changes the collection.
  for (let webhook = 0; webhook < 3; webhook++) {
    const { length } = shop.reads;
    await shop.mark(1, "collections/update");
    await waitUntil(() => shop.reads.length > length);
    await passTime(shop, 32);
  }
  expect(await stateOf(shop)).toMatchObject({ problem: { code: "changes_late" } });
  expect((await stateOf(shop))?.oldestChange).toBeCloseTo(96 * 60, -2);
}, 30_000);

it("starts the age of a large collection at its turn, or at a webhook before it", async () => {
  const [queued, changed] = await Promise.all([new TestShop().install(), new TestShop().install()]);
  for (const shop of [queued, changed]) {
    // 10,000 pages need 3 hours and 48 minutes.
    await markCollections(shop, { 1: 10_000 }, new Date());
    await passTime(shop, 200);
    // The next comparison finds the same change.
    await markCollections(shop, { 1: 10_000 }, new Date());
    expect(await stateOf(shop), "it waits on purpose").toMatchObject({ oldestChange: null });
  }
  await passTime(queued, 78);
  expect((await stateOf(queued))?.problem, "50 minutes after its turn").toBeUndefined();
  await passTime(queued, 20);
  expect(await stateOf(queued)).toMatchObject({ problem: { code: "changes_late" } });

  await changed.mark(1, "collections/update");
  await passTime(changed, 10);
  expect((await stateOf(changed))?.oldestChange).toBeCloseTo(10 * 60, -2);
});

it("starts the age at a webhook that arrives during the read before it", async () => {
  const shop = await new TestShop().install();
  shop.setProduct(1, "Old");
  const release = holdFirstRead(shop);
  await shop.mark();
  await passTime(shop, 30);
  startServer([shop]);
  await waitUntil(() => shop.reads.length === 1);
  await shop.mark();
  shop.answer = () => Promise.reject(new ShopifyError("Shopify refused a query with 500", 500));
  release();
  await waitUntil(() => shop.reads.length > 1);
  expect((await stateOf(shop))?.oldestChange).toBeLessThan(60);
}, 20_000);

it("waits when Shopify gets too many queries, and does not count this as a failure", async () => {
  const shop = await new TestShop().install();
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) {
    shop.setProduct(id, "Lamp");
    await shop.mark(id);
  }
  let isBusy = true;
  shop.answer = (answer) =>
    isBusy ? Promise.reject(refusedQuery(["THROTTLED"])) : Promise.resolve(answer);
  startServer([shop]);
  await waitUntil(() => shop.reads.length === 5);
  await sleep(1000);
  expect(shop.reads, "the other items must also wait").toHaveLength(5);
  for (const change of await shop.changes()) {
    expect(change).toMatchObject({ isDue: true, attempts: 0 });
  }
  isBusy = false;
  await waitUntil(shop.areAllDone);
  expect(await shop.catalog.listProductIds()).toHaveLength(8);
});

describe("a product that moves into a collection without a webhook for the collection", () => {
  const TIMES = { everyMs: 200, forMs: 4000 };
  const startWatch = (shops: TestShop[], times = TIMES) =>
    startServer(shops, (options, pool, connectApi) =>
      runChanges(options, pool, createCatalog(pool), connectApi, times),
    );
  const productsOf = async (shop: TestShop, id: number) =>
    (await shop.catalog.readCollectionForMerchant(gid("Collection", id)))?.productIds.length;
  /** Shopify gives a collection a new time when its products change. */
  const setCollection = (shop: TestShop, id: number, productIds: number[]) => {
    const others = shop.store.collections.filter((one) => one.id !== id);
    const collection = { id, title: `Set ${id}`, productIds, updatedAt: new Date() };
    shop.store = { ...shop.store, collections: [...others, collection] };
  };
  /** The catalog is equal to Shopify, and nothing changed for a long time. */
  async function installWith(members: Record<number, number[]>, products = 3) {
    const shop = await new TestShop().install();
    for (let id = 1; id <= products; id++) shop.setProduct(id, "Lamp");
    for (const [id, productIds] of Object.entries(members)) {
      setCollection(shop, Number(id), productIds);
    }
    const old = new Date(Date.now() - 3_600_000);
    shop.store.collections = shop.store.collections.map((one) => ({ ...one, updatedAt: old }));
    await shop.catalog.saveCollections(
      Object.entries(members).map(([id, productIds]) => ({
        id: gid("Collection", Number(id)),
        title: { en: "Set" },
        productIds: productIds.map((product) => gid("Product", product)),
      })),
    );
    return shop;
  }
  /** Keeps the times of the questions about the changed collections. */
  function spyOnQuestions(
    shop: TestShop,
    refuse: () => ShopifyError | undefined = () => undefined,
  ) {
    const times: number[] = [];
    const { graphql } = shop;
    shop.graphql = (query, variables) => {
      if (!query.includes("page: collections(")) return graphql(query, variables);
      times.push(Date.now());
      const error = refuse();
      return error ? Promise.reject(error) : graphql(query, variables);
    };
    return times;
  }
  const readsOf = (shop: TestShop, type: string) =>
    shop.reads.filter((id) => id.includes(`/${type}/`));
  const numbers = (length: number, first = 1) =>
    Array.from({ length }, (_, index) => first + index);

  it("finds a late move in and out, also when Shopify refuses questions", async () => {
    const shop = await installWith({ 1: [1], 2: [1, 2] });
    let refusals = 3;
    const questions = spyOnQuestions(shop, () =>
      refusals-- > 0 ? refusedQuery(["THROTTLED"]) : undefined,
    );
    startWatch([shop]);
    await shop.mark(1);
    await sleep(2000);
    expect(readsOf(shop, "Collection")).toEqual([]);
    setCollection(shop, 1, []);
    setCollection(shop, 2, [1, 2, 3]);
    await waitUntil(async () => (await productsOf(shop, 1)) === 0, 1500);
    await waitUntil(async () => (await productsOf(shop, 2)) === 3, 1500);
    // The questions have an end.
    await sleep(3000);
    const { length } = questions;
    await sleep(1000);
    expect(questions).toHaveLength(length);
    expect(log).toEqual([]);
  });

  it("does not read a collection whose products only changed their data", async () => {
    const shop = await installWith({ 1: [1, 2] });
    startWatch([shop]);
    setCollection(shop, 1, [1, 2]);
    setCollection(shop, 9, [1, 2]);
    await shop.mark(1);
    await sleep(1500);
    // The catalog does not have the second one, because it is not in the Online Store.
    expect(shop.reads).toEqual([gid("Product", 1)]);
  });

  it("asks at the same times for a product that changes again and again", async () => {
    const shop = await installWith({ 1: [1] });
    // An idle server looks for work each 0.5 seconds, so the product has a new read before each question.
    startWatch([shop], { everyMs: 1000, forMs: 4000 });
    let isBusy = true;
    const busy = (async () => {
      while (isBusy) {
        await shop.mark(1);
        await sleep(100);
      }
    })();
    await sleep(1000);
    setCollection(shop, 1, [1, 2]);
    await waitUntil(async () => (await productsOf(shop, 1)) === 2, 4000).finally(() => {
      isBusy = false;
    });
    await busy;
  });

  it("asks not more for many products, and finds a collection after the first page", async () => {
    const ids = numbers(300);
    const shop = await installWith(Object.fromEntries(ids.map((id) => [id, [1]])), 300);
    const questions = spyOnQuestions(shop);
    startWatch([shop]);
    for (const id of ids) setCollection(shop, id, [1]);
    // The order of the pages is the order of the list, so this one is on the second page.
    setCollection(shop, 300, [1, 2]);
    const start = Date.now();
    await Promise.all(ids.map((id) => shop.mark(id)));
    await waitUntil(async () => (await productsOf(shop, 300)) === 2);
    await waitUntil(async () => (await shop.catalog.listProductIds()).length === 300);
    expect(questions.length).toBeLessThanOrEqual((Date.now() - start) / TIMES.everyMs + 1);
    expect(readsOf(shop, "Collection").every((id) => id === gid("Collection", 300))).toBe(true);
  }, 30_000);

  it("reads a large collection with a wait, and lets other changes go first", async () => {
    const many = numbers(1000);
    const large = [1, 2, 3, 4, 5];
    const shop = await installWith(Object.fromEntries(large.map((id) => [id, many])), 1100);
    const other = await installWith({}, 1);
    // Each collection has 5 pages with the products that come, and Shopify is slow.
    const pages: number[] = [];
    shop.answer = async (answer, id) => {
      if (!id.includes("/Collection/")) return answer;
      if (id === gid("Collection", 1)) pages.push(Date.now());
      await sleep(700);
      return answer;
    };
    startWatch([shop, other]);
    const waits: number[] = [];
    const end = Date.now() + 12_000;
    for (let next = 1; Date.now() < end; next++) {
      for (const id of large) setCollection(shop, id, numbers(1000 + next));
      await shop.mark(1);
      for (const [one, id] of [
        [shop, 2],
        [other, 1],
      ] as const) {
        const title = `Lamp ${next}`;
        one.setProduct(id, title);
        const start = Date.now();
        await one.mark(id);
        await waitUntil(async () => (await one.titleOf(id)) === title);
        waits.push(Date.now() - start);
      }
      await sleep(300);
    }
    expect(waits.length).toBeGreaterThan(5);
    expect(Math.max(...waits), "a normal change of the two shops").toBeLessThan(2000);
    // Each read has 5 pages, thus 7 seconds.
    const starts = pages.filter((_, index) => index % 5 === 0);
    expect(starts.length).toBeGreaterThan(1);
    const pauses = starts.slice(1).map((start, index) => start - (starts[index] ?? 0));
    expect(Math.min(...pauses), "between two reads of the first collection").toBeGreaterThan(6900);
  }, 60_000);

  /** Marks a move in collections with these numbers of pages, and gives the seconds before each read. */
  async function markMoves(shop: TestShop, pages: number[]) {
    const updatedAt = new Date().toISOString();
    const moved = pages.map((pages, index) => ({
      id: gid("Collection", 1001 + index),
      updatedAt,
      pages,
    }));
    await markMoved(pool, shop.domain, moved);
    const { rows } = await pool.query<{ wait: number }>(
      `select extract(epoch from due_at - now())::float8 as wait
       from shopify_change where shop = $1 order by item_id`,
      [shop.domain],
    );
    return rows.map(({ wait }) => Math.max(0, Math.round(wait)));
  }
  const endReads = (shop: TestShop) =>
    pool.query("update shopify_change set due_at = null, read_at = now() where shop = $1", [
      shop.domain,
    ]);

  it("lets a collection wait only for itself and the smaller ones", async () => {
    const shop = await new TestShop().install();
    // Before the largest one, there are 31 pages, and 25 are free.
    expect(await markMoves(shop, [40, 1, 20, 10])).toEqual([8, 0, 0, 0]);
    await endReads(shop);
    expect(await markMoves(shop, [40, 1, 20, 10])).toEqual([99, 1, 43, 15]);
  });

  it("does not let a small collection wait for large ones after its read", async () => {
    const shop = await new TestShop().install();
    const pages = [1, 100, 100, 100, 100, 100];
    await markMoves(shop, pages);
    await endReads(shop);
    // On its own, the comparison needs 5 minutes, and more for the pages that are not free.
    expect(await markMoves(shop, pages)).toEqual([1, 141, 281, 421, 561, 701]);
  });

  it("lets a collection of one page wait 5 minutes at most, as the comparison does", async () => {
    const shop = await new TestShop().install();
    const pages = numbers(400).map(() => 1);
    expect(Math.max(...(await markMoves(shop, pages)))).toBeLessThanOrEqual(300);
    await endReads(shop);
    expect(Math.max(...(await markMoves(shop, pages)))).toBe(300);
  });

  it("makes a collection earlier that waits for a comparison, but not one after a failure", async () => {
    const shop = await new TestShop().install();
    expect(await markCollections(shop, { 1001: 1000, 1002: 1000 }, new Date())).toEqual({
      1001: 1100,
      1002: 2500,
    });
    expect(await markMoves(shop, [100, 100])).toEqual([0, 105]);
    // The next questions find the same moves.
    expect(await markMoves(shop, [100, 100])).toEqual([0, 105]);
    await pool.query(
      `update shopify_change set attempts = 8, due_at = now() + interval '250 seconds'
       where shop = $1`,
      [shop.domain],
    );
    expect(await markMoves(shop, [100, 100])).toEqual([250, 250]);
  });

  it("finds the move in a comparison, before large collections that did not move", async () => {
    const all = numbers(24_000);
    const shop = await installWith({ 1: [1] }, 1);
    // The comparison finds 388 pages. Only 214 are free, and the collection with the move is the last.
    for (const id of [2, 3, 4]) setCollection(shop, id, all);
    setCollection(shop, 1, numbers(25_000));
    await compareNow(shop);
    const { rows } = await pool.query<{ isDue: boolean }>(
      `select due_at <= now() as "isDue" from shopify_change where shop = $1 and item_id = $2`,
      [shop.domain, gid("Collection", 1)],
    );
    expect(rows).toEqual([{ isDue: true }]);
  });

  it("does not compare the numbers of products that Shopify does not count", async () => {
    const shop = await installWith({ 1: numbers(26_000), 2: numbers(25_000) }, 1);
    // For more than 25,000 products, Shopify always tells the same number.
    setCollection(shop, 1, numbers(26_001));
    setCollection(shop, 2, numbers(25_001));
    startWatch([shop]);
    await shop.mark(1);
    await waitUntil(() => shop.reads.includes(gid("Collection", 2)));
    await sleep(1000);
    expect(shop.reads).not.toContain(gid("Collection", 1));
  });
});

it("uses an app that has access, also when the app of the last import is gone", async () => {
  const shop = await new TestShop().install();
  await pool.query("update shopify_installation set tokens = null, access_expires_at = null");
  shop.setProduct(1, "Lamp");
  await shop.mark();
  startServer([shop]);
  startServer([shop], runComparisons);
  await sleep(1200);
  expect(shop.reads, "no app has access").toEqual([]);

  await pool.query(
    `insert into shopify_installation (shop, client_id, tokens, access_expires_at, scopes,
       scopes_at, confirmed_at)
     values ($1, 'other-app', '', now(), '{}', now(), now())`,
    [shop.domain],
  );
  await waitUntil(async () => (await shop.titleOf()) === "Lamp");
  shop.setProduct(2, "Chair", { updatedAt: new Date(Date.now() + 1000) });
  await pool.query("update shopify_import set next_comparison_at = now()");
  await waitUntil(async () => (await shop.titleOf(2)) === "Chair");
  expect([...shop.users]).toEqual(["other-app"]);
});

it("removes a product that the database refuses, and does not read it again and again", async () => {
  const shop = await new TestShop().install();
  shop.setProduct(1, "Lamp");
  await shop.mark();
  startServer([shop]);
  await waitUntil(async () => (await shop.titleOf()) === "Lamp");
  shop.setProduct(1, "Bad", { variants: [{ value: "Red", price: -1 }] });
  await shop.mark();
  await waitUntil(shop.areAllDone);
  expect(await shop.catalog.listProductIds()).toEqual([]);
  expect(log).toHaveLength(1);
  expect(log[0]).toContain(gid("Product", 1));
  expect(log[0]).not.toContain("Bad");
});

it("ignores a webhook without a usable ID or topic, and from an app that the shop does not have", async () => {
  const shop = await new TestShop().install();
  const strange = [0, -1, 1.5, 2 ** 53, "1", "1' or true", null, true, [1], { id: 1 }];
  for (const id of strange) await shop.mark(id);
  for (const topic of ["products/publish", "xproducts/update", "orders/create", "collections/"]) {
    await shop.mark(1, topic);
  }
  await shop.mark(1, "products/update", "app-of-a-different-merchant");
  expect(await shop.changes()).toEqual([]);

  await shop.mark(1, "products/delete");
  await shop.mark(1, "collections/create");
  expect((await shop.changes()).map(({ id }) => id)).toEqual([
    gid("Collection", 1),
    gid("Product", 1),
  ]);
});

it("compares with the last read, so that only a missed change needs a new one", async () => {
  const shop = await new TestShop().install();
  for (const id of [1, 2, 3]) shop.setProduct(id, "Old");
  shop.setProduct(4, "Older than the import", { updatedAt: new Date(Date.now() - 60_000) });
  await Promise.all([1, 2, 3].map((id) => shop.mark(id)));
  startServer([shop]);
  await waitUntil(shop.areAllDone);

  shop.setProduct(2, "New", { updatedAt: new Date(Date.now() + 1000) });
  await pool.query(
    "update shopify_change set read_at = now() - interval '2 days' where item_id = $1",
    [gid("Product", 3)],
  );
  shop.store = {
    ...shop.store,
    products: shop.store.products.filter(({ id }) => id !== 3),
  };
  startServer([shop], runComparisons);
  await waitUntil(async () => (await shop.titleOf(2)) === "New");
  expect(shop.reads.toSorted()).toEqual([1, 2, 2, 3].map((id) => gid("Product", id)));
  expect((await shop.changes()).map(({ id }) => id)).toEqual(
    [1, 2].map((id) => gid("Product", id)),
  );
  expect(log).toEqual([]);
});

/** Does one comparison that Shopify answers. */
async function compareNow(shop: TestShop, run = runComparisons) {
  await pool.query(
    "update shopify_import set next_comparison_at = now(), compared_at = null where shop = $1",
    [shop.domain],
  );
  const stop = startServer([shop], run);
  await waitUntil(async () => (await stateOf(shop))?.lastComparison !== null);
  await stop();
}

it("completes a comparison while a merchant changes the pixel", async () => {
  const shop = await new TestShop().install();
  const { promise, resolve: release } = Promise.withResolvers<void>();
  const click = inPixelTurn(shop.storeId, () => promise);
  // Only some comparisons run together, so a wait here would stop those of the other stores.
  await compareNow(shop, (options, pool, connectApi) =>
    runComparisons(options, pool, connectApi, "https://search.example.com"),
  );
  release();
  await click;
});

it("does not count a comparison that Shopify refuses at the first request", async () => {
  const shop = await new TestShop().install();
  await pool.query(
    "update shopify_import set compared_at = now() - interval '40 minutes' where shop = $1",
    [shop.domain],
  );
  const { graphql } = shop;
  let requests = 0;
  shop.graphql = () => {
    requests++;
    return Promise.reject(new ShopifyError("Shopify refused a query with 503", 503));
  };
  const stop = startServer([shop], runComparisons);
  await waitUntil(() => log.length > 0);
  await stop();
  expect(requests).toBe(1);
  expect(await stateOf(shop)).toMatchObject({ problem: { code: "comparison_late" } });

  shop.graphql = graphql;
  await compareNow(shop);
  expect((await stateOf(shop))?.problem).toBeUndefined();
});

it("keeps a change that the server gave up until something reads it", async () => {
  const shop = await new TestShop().install();
  const longAgo = { updatedAt: new Date(Date.now() - 3_600_000) };
  for (const id of [1, 2]) shop.setProduct(id, "Old", longAgo);
  startServer([shop]);
  await Promise.all([1, 2].map((id) => shop.mark(id)));
  await waitUntil(shop.areAllDone);
  // The comparison does not find these two changes, because they are too old.
  shop.setProduct(1, "New", longAgo);
  shop.store.products = shop.store.products.filter(({ id }) => id !== 2);
  shop.answer = () => Promise.reject(new ShopifyError("Shopify refused a query with 500", 500));
  await Promise.all([1, 2].map((id) => shop.mark(id)));
  while (!(await shop.areAllDone())) {
    await pool.query("update shopify_change set due_at = now() where due_at is not null");
    await sleep(20);
  }
  const passDays = () =>
    pool.query("update shopify_change set read_at = read_at - interval '2 days'");

  await passDays();
  await passTime(shop, 95);
  await compareNow(shop);
  expect(await stateOf(shop)).toMatchObject({ problem: { code: "changes_late" } });
  expect(await shop.changes()).toHaveLength(2);
  expect([await shop.titleOf(1), await shop.titleOf(2)]).toEqual(["Old", "Old"]);

  shop.answer = async (answer) => answer;
  await Promise.all([1, 2].map((id) => shop.mark(id)));
  await waitUntil(shop.areAllDone);
  expect(await stateOf(shop)).toMatchObject({ oldestChange: null });
  // Shopify does not have the second one now.
  expect([await shop.titleOf(1), await shop.titleOf(2)]).toEqual(["New", undefined]);
  await compareNow(shop);
  expect(await shop.changes(), "the reads are new").toHaveLength(2);
  await passDays();
  await compareNow(shop);
  expect(await shop.changes(), "no row stays without an end").toEqual([]);
}, 30_000);

/** Marks collections with these numbers of pages, and gives the seconds before each read. */
async function markCollections(
  shop: TestShop,
  pages: Record<number, number>,
  changedAt: Date,
): Promise<Record<string, number>> {
  const items = Object.entries(pages).map(([id, pages]) => ({
    id: gid("Collection", id),
    updatedAt: changedAt.toISOString(),
    pages,
  }));
  await inTransaction(pool, (client) => markFound(client, shop.domain, items));
  const { rows } = await pool.query<{ id: string; wait: number }>(
    `select item_id as id, round(extract(epoch from due_at - marked_at))::integer as wait
     from shopify_change where shop = $1 and due_at is not null`,
    [shop.domain],
  );
  return Object.fromEntries(rows.map(({ id, wait }) => [id.split("/").at(-1), wait]));
}

it("lets a large collection wait, but not the small ones", async () => {
  const shop = await new TestShop().install();
  // 1,002 pages need 1,403 seconds, and the first 300 are free.
  const waits = await markCollections(shop, { 1: 1000, 2: 1, 3: 1 }, new Date());
  expect(waits).toEqual({ 1: 1103, 2: 0, 3: 0 });
  // The large one waits already. The merchant changes it, and then it does not wait.
  await shop.mark(1, "collections/update");
  expect(await markCollections(shop, {}, new Date())).toEqual({ 1: 0, 2: 0, 3: 0 });
});

it("does not wait when a webhook arrives during the comparison", async () => {
  const shop = await new TestShop().install();
  const webhook = await pool.connect();
  await webhook.query("begin");
  await webhook.query("insert into shopify_change (shop, item_id) values ($1, $2)", [
    shop.domain,
    gid("Collection", 1),
  ]);
  const waits = markCollections(shop, { 1: 1000 }, new Date());
  await sleep(300);
  await webhook.query("commit");
  webhook.release();
  expect((await waits)[1]).toBeLessThanOrEqual(0);
});

it("puts a new collection after those of the same size that wait already", async () => {
  const shop = await new TestShop().install();
  const first = new Date();
  expect(await markCollections(shop, { 1: 200, 2: 200, 3: 200 }, first)).toEqual({
    1: 0,
    2: 260,
    3: 540,
  });
  await pool.query(
    "update shopify_change set due_at = null, updated_at = $3 where shop = $1 and item_id = $2",
    [shop.domain, gid("Collection", 1), first],
  );
  // The catalog has this change of the first one, so it takes no place.
  expect(await markCollections(shop, { 1: 200, 4: 200 }, first)).toMatchObject({ 4: 0 });
  await pool.query("delete from shopify_change where item_id = $1", [gid("Collection", 4)]);
  const waits = await markCollections(shop, { 1: 200, 2: 200, 3: 200 }, new Date());
  expect(waits).toEqual({ 1: 540, 2: 260, 3: 540 });
});

it("reads each collection of one page after the next comparison, also when there are many", async () => {
  const shop = await new TestShop().install();
  const pages = Object.fromEntries(Array.from({ length: 900 }, (_, index) => [index + 1, 1]));
  const waits = await markCollections(shop, { ...pages, 1000: 2 }, new Date());
  expect(Object.keys(waits)).toHaveLength(901);
  expect(waits[1000]).toBe(963);
  expect(Object.values(waits).filter((wait) => wait > 0)).toHaveLength(1);
});

it("does not start an import when many collections wait for a later time", async () => {
  const shop = await new TestShop().install();
  const pages = Object.fromEntries(Array.from({ length: 1200 }, (_, index) => [index + 1, 50]));
  await markCollections(shop, pages, new Date());
  await pool.query("update shopify_import set next_import_at = now() + interval '1 day'");
  const isImporting = async () => {
    await queueRegularImports(pool);
    const { rows } = await pool.query(
      "select next_attempt_at from shopify_import where shop = $1",
      [shop.domain],
    );
    return rows[0].next_attempt_at !== null;
  };
  expect(await isImporting()).toBe(false);
  await pool.query("update shopify_change set due_at = now() where shop = $1", [shop.domain]);
  expect(await isImporting()).toBe(true);
});

it("counts the pages of a collection, and gives a product no place in the queue", async () => {
  const shop = await new TestShop().install();
  const updatedAt = new Date();
  for (let id = 1; id <= 300; id++) shop.setProduct(id, `Lamp ${id}`, { updatedAt });
  const all = Array.from({ length: 25_000 }, (_, index) => index + 1);
  shop.store = {
    ...shop.store,
    collections: [
      { id: 1, title: "Small", productIds: [1], updatedAt },
      ...[2, 3, 4].map((id) => ({ id, title: "Large", productIds: all, updatedAt })),
      { id: 5, title: "Largest", productIds: [...all, 1], updatedAt },
    ],
  };
  const stop = new AbortController();
  const running = runComparisons({ signal: stop.signal, log: () => {} }, pool, () => shop.graphql);
  stops.push(async () => {
    stop.abort();
    await running;
  });
  await pool.query("update shopify_import set next_comparison_at = now() where shop = $1", [
    shop.domain,
  ]);
  const readWaits = async () => {
    const { rows } = await pool.query<{ wait: number }>(
      `select round(extract(epoch from due_at - marked_at))::integer as wait from shopify_change
       where shop = $1 and item_id like '%Collection%' order by item_id`,
      [shop.domain],
    );
    return rows.map(({ wait }) => wait);
  };
  // 1, 100, 100, 100 and 1,000 pages.
  await expect.poll(readWaits).toEqual([0, 0, 0, 121, 1521]);
});
