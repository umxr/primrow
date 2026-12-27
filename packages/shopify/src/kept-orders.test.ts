import { createCatalog, migrate, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { ShopifyError } from "./api.ts";
import type { CollectionOrders } from "./collection-order.ts";
import { readMerchantOrders, updateMerchantOrder } from "./collection-order.ts";
import { migrations } from "./index.ts";
import { createKeptOrders, type KeptOrders, runKeptOrders } from "./kept-orders.ts";
import type { Installation } from "./shopify.ts";

let database: TestDatabase;
let pool: Pool;
let kept: KeptOrders;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  await migrate(pool, migrations);
  kept = createKeptOrders(pool, async () => {});
}, 120_000);
beforeEach(() => pool.query("delete from shopify_collection_order"));
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

let shopCount = 0;
/** A shop with the app and its permission, after the first import. */
async function addShop() {
  const domain = `kept-${++shopCount}.myshopify.com`;
  const storeId = await createCatalog(pool).createStore({ defaultLocale: "en" });
  await pool.query("insert into shopify_shop (domain, store_id) values ($1, $2)", [
    domain,
    storeId,
  ]);
  await pool.query(
    `insert into shopify_installation (shop, client_id, tokens, access_expires_at, scopes,
       scopes_at, confirmed_at)
     values ($1, 'app', '', now(), '{write_products}', now(), now())`,
    [domain],
  );
  await pool.query(
    `insert into shopify_import (shop, client_id, run_id, started_at, attempts, state, plan)
     values ($1, 'app', gen_random_uuid(), now(), 0, '{"step": "done"}', '{}')`,
    [domain],
  );
  return {
    domain,
    storeId,
    state: async () => (await kept.read(storeId)).collections[0]?.state,
    /** The seconds until the next check. */
    async wait() {
      const { rows } = await pool.query<{ wait: number }>(
        `select extract(epoch from due_at - now())::float as wait
         from shopify_collection_order where shop = $1`,
        [domain],
      );
      return rows[0]?.wait;
    },
  };
}

type Work = (installation: Installation, id: string) => Promise<boolean>;
/** Runs the job during `test`, with these functions in place of Shopify and of the search engine. */
async function withJob(
  parts: { order?: Work; restore?: Work; orderOf?: (storeId: StoreId) => Promise<string[]> },
  test: (calls: { order: string[]; restore: string[] }) => Promise<void>,
) {
  const calls = { order: [] as string[], restore: [] as string[] };
  const orders: CollectionOrders = {
    async orderCollection(installation, id) {
      calls.order.push(installation.shop);
      return (await parts.order?.(installation, id)) ?? true;
    },
    async restoreCollection(installation, id) {
      calls.restore.push(installation.shop);
      return (await parts.restore?.(installation, id)) ?? true;
    },
  };
  const controller = new AbortController();
  const running = runKeptOrders(
    { signal: controller.signal, log: () => {} },
    pool,
    orders,
    parts.orderOf ?? (async () => ["1", "2"]),
  );
  try {
    await test(calls);
  } finally {
    controller.abort();
    await running;
  }
}

const SOON = { timeout: 4000, interval: 20 };

it("does the last request of the merchant after a slow check", async () => {
  const shop = await addShop();
  const slow = Promise.withResolvers<string[]>();
  await kept.start(shop.storeId, "1");
  await withJob({ orderOf: () => slow.promise }, async (calls) => {
    await vi.waitFor(async () => expect(await shop.wait()).toBeGreaterThan(30), SOON);
    await kept.stop(shop.storeId, "1");
    await vi.waitFor(() => expect(calls.restore).toHaveLength(1), SOON);
    // The false restore keeps the row. The end of the old check must not change its next time.
    await pool.query("update shopify_collection_order set due_at = now() + interval '1 hour'");
    slow.resolve(["1", "2"]);
    await vi.waitFor(() => expect(calls.order).toHaveLength(1), SOON);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await shop.wait()).toBeGreaterThan(3000);
    expect(await shop.state()).toBe("ending");

    // The merchant wants our order again before the old one is back.
    await kept.start(shop.storeId, "1");
    await vi.waitFor(() => expect(calls.order).toHaveLength(2), SOON);
    await vi.waitFor(async () => expect(await shop.state()).toBe("written"), SOON);
    expect(calls.restore).toHaveLength(1);
  });
});

it.each(["complete", "failed"])(
  "does not trust an old check after a %s restore and a new start",
  async (end) => {
    const shop = await addShop();
    const slow = Promise.withResolvers<string[]>();
    let checks = 0;
    const orderOf = async () => (++checks === 2 ? slow.promise : ["1", "2"]);
    const restore = async () => {
      if (end === "failed") throw new ShopifyError("Shopify did not answer");
      await pool.query("delete from shopify_collection_order where not is_wanted");
      return true;
    };
    const setDue = () => pool.query("update shopify_collection_order set due_at = now()");
    await kept.start(shop.storeId, "1");
    await withJob({ orderOf, restore }, async (calls) => {
      await vi.waitFor(async () => expect(await shop.state()).toBe("written"), SOON);
      // The second check finds the same order, but it is slow.
      await setDue();
      await vi.waitFor(() => expect(checks).toBe(2), SOON);
      await kept.stop(shop.storeId, "1");
      await vi.waitFor(() => expect(calls.restore).not.toHaveLength(0), SOON);
      if (end === "complete") {
        await vi.waitFor(async () => expect(await shop.state()).toBeUndefined(), SOON);
      }
      // Without a plan, the job takes no new check. Thus the old one ends before the new one starts.
      const setPlan = (plan: string | null) =>
        pool.query("update shopify_import set plan = $2 where shop = $1", [shop.domain, plan]);
      await setPlan(null);
      await kept.start(shop.storeId, "1");
      slow.resolve(["1", "2"]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await shop.state()).toBe("waiting");
      expect(await shop.wait(), "the new check does not wait").toBeLessThan(0);
      await setPlan("{}");
      await vi.waitFor(() => expect(calls.order).toHaveLength(2), SOON);
    });
  },
);

it("writes our order again after a part of the old one", async () => {
  const shop = await addShop();
  const restore = () => Promise.reject(new ShopifyError("Shopify did not answer"));
  await kept.start(shop.storeId, "1");
  await withJob({ restore }, async (calls) => {
    await vi.waitFor(async () => expect(await shop.state()).toBe("written"), SOON);
    await kept.stop(shop.storeId, "1");
    await vi.waitFor(() => expect(calls.restore).not.toHaveLength(0), SOON);
    await kept.start(shop.storeId, "1");
    await vi.waitFor(() => expect(calls.order).toHaveLength(2), SOON);
  });
});

it("tries again when a change without an answer cannot arrive now", async () => {
  const shop = await addShop();
  await kept.start(shop.storeId, "1");
  // The job must not start before the first step.
  await pool.query("update shopify_collection_order set due_at = now() + interval '1 hour'");
  // After many failures, the pause is 10 minutes.
  const set = (sentAt: string) =>
    pool.query(
      `update shopify_collection_order set attempts = 12, due_at = now(),
         sent_at = now() - $1::interval`,
      [sentAt],
    );
  const order = () => Promise.reject(new ShopifyError("The order is not sure"));
  await withJob({ order }, async (calls) => {
    for (const [sentAt, from, to] of [
      ["8 minutes", 100, 125],
      ["11 minutes", 500, 601],
    ] as const) {
      const { length } = calls.order;
      await set(sentAt);
      await vi.waitFor(() => expect(calls.order).toHaveLength(length + 1), SOON);
      await vi.waitFor(async () => expect(await shop.wait()).toBeGreaterThan(61), SOON);
      expect(await shop.wait()).toBeGreaterThan(from);
      expect(await shop.wait()).toBeLessThan(to);
    }
  });
});

it("looks again when Shopify told about a change during a write", async () => {
  const shop = await addShop();
  await kept.start(shop.storeId, "1");
  await pool.query("update shopify_collection_order set sort_order = 'PRICE_ASC'");
  const setDue = (time: string) =>
    pool.query("update shopify_collection_order set due_at = now() + $1::interval", [time]);
  await setDue("1 hour");
  let isRead = false;
  const order = async () => {
    if (isRead) return true;
    isRead = true;
    const saved = (await readMerchantOrders(pool, shop.domain, ["1"])).get("1");
    if (saved) await updateMerchantOrder(pool, shop.domain, "1", saved, saved);
    // The read also starts a check immediately. This test is about the end of the active one.
    await setDue("1 hour");
    return true;
  };
  await withJob({ order }, async (calls) => {
    // The second check writes again, and the third one finds the same order.
    for (const writes of [1, 2, 2]) {
      await setDue("0 seconds");
      // First the claim of 60 seconds, and then the pause of 15 seconds after the check.
      await vi.waitFor(async () => expect(await shop.wait()).toBeGreaterThan(5), SOON);
      await vi.waitFor(async () => expect(await shop.wait()).toBeLessThan(20), SOON);
      expect(calls.order).toHaveLength(writes);
    }
  });
});

it("waits for the usual time while a different process writes the order", async () => {
  const shop = await addShop();
  await kept.start(shop.storeId, "1");
  await withJob({ order: async () => false }, async (calls) => {
    await vi.waitFor(() => expect(calls.order).toHaveLength(1), SOON);
    await vi.waitFor(async () => expect(await shop.wait()).toBeLessThan(20), SOON);
    expect(await shop.wait()).toBeGreaterThan(10);
  });
});

it("keeps a place for the other stores when one store is slow", async () => {
  const [slow, other] = [await addShop(), await addShop()];
  for (let id = 1; id <= 8; id++) await kept.start(slow.storeId, `${id}`);
  const end = Promise.withResolvers<boolean>();
  const order: Work = async ({ shop }) => (shop === slow.domain ? end.promise : true);
  await withJob({ order }, async (calls) => {
    await vi.waitFor(() => expect(calls.order.length).toBeGreaterThan(1), SOON);
    await kept.start(other.storeId, "1");
    await vi.waitFor(() => expect(calls.order).toContain(other.domain), SOON);
    expect(calls.order.filter((shop) => shop === slow.domain)).toHaveLength(2);
    end.resolve(true);
    await vi.waitFor(() => expect(calls.order).toHaveLength(9), SOON);
  });
});

it("accepts 200 collections of a store, also at the same time", async () => {
  const [shop, other] = [await addShop(), await addShop()];
  await kept.start(other.storeId, "1");
  await pool.query(
    `insert into shopify_collection_order (shop, collection_id)
     select $1, 'c' || number from generate_series(1, 195) number`,
    [shop.domain],
  );
  const starts = Array.from({ length: 10 }, (_, id) => kept.start(shop.storeId, `${id}`));
  const answers = await Promise.all(starts);
  expect(answers.filter((answer) => answer === "started")).toHaveLength(5);
  expect(answers.filter((answer) => answer === "too_many")).toHaveLength(5);
  expect((await kept.read(shop.storeId)).collections).toHaveLength(200);
  expect(await kept.start(shop.storeId, "c1"), "one that is on").toBe("started");
});
