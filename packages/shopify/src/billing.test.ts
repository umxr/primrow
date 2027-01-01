import { randomUUID } from "node:crypto";
import { createCatalog, inTransaction, migrate } from "@primrow/core";
import { Pool, type PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { type Graphql, NoAccessError, ShopifyError } from "./api.ts";
import { createBilling, endOldStops, forgetPlan, type PaidApp } from "./billing.ts";
import { migrations } from "./index.ts";

const clientId = "paid";
let database: TestDatabase;
let pool: Pool;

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
  asked = [];
  answers = [];
  askShop.mockReset().mockResolvedValue(ids);
  vi.stubGlobal("fetch", () => {
    return new Promise<Response>((resolve) => {
      answers.push((activeSubscription, status = 200) =>
        resolve(Response.json({ data: { activeSubscription } }, { status })),
      );
    });
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await pool.query("delete from store");
});

const ids = {
  shop: { id: "gid://shopify/Shop/1" },
  currentAppInstallation: { app: { id: "gid://shopify/App/1", handle: "paid-app" } },
};
const askShop = vi.fn();
/** The shops in the order of the questions to Shopify. */
let asked: string[];
/** The questions to the Partner API. Each one waits until the test answers. */
let answers: ((subscription: object | null, status?: number) => void)[];
const answer = async (number: number) => {
  await vi.waitFor(() => expect(answers.length).toBeGreaterThan(number), 10_000);
  return answers[number] as (typeof answers)[number];
};

const plans = new Map(
  ["Old", "New"].map((name) => [name, { name, maxProducts: 1, maxSearches: 1 }]),
);
/** As each server has its own. */
const makeBilling = (database = pool) =>
  createBilling(
    database,
    ({ shop }) => {
      asked.push(shop);
      return askShop as unknown as Graphql;
    },
    { clientId, partner: { id: "1", token: "hidden" }, plans },
    () => {},
  );
/** Starts the background of one server, and gives its stop. It also stops when the test fails. */
function startBackground(billing = makeBilling()) {
  const stopping = new AbortController();
  onTestFinished(() => stopping.abort());
  const work = billing.run({ signal: stopping.signal, log: () => {} });
  return () => {
    stopping.abort();
    return work;
  };
}
const active = (handle: string) => ({
  cancelAtEndOfCycle: false,
  trialEndsAt: null,
  currentBillingCycle: { endTime: new Date(Date.now() + 86_400_000).toISOString() },
  items: [{ handle }],
  pendingUpdate: null,
});

async function addShop() {
  const shop = `${randomUUID()}.myshopify.com`;
  const storeId = await createCatalog(pool).createStore({ defaultLocale: "en" });
  await pool.query("insert into shopify_shop (domain, store_id) values ($1, $2)", [shop, storeId]);
  await pool.query(
    `insert into shopify_installation (shop, client_id, tokens, access_expires_at, scopes,
       scopes_at, confirmed_at)
     values ($1, $2, '', now(), '{}', now(), now())`,
    [shop, clientId],
  );
  return { shop, storeId };
}

const addRead = (shop: string, minutes: number) =>
  pool.query(
    `insert into shopify_billing (shop, client_id, next_read_at)
     values ($1, $2, now() + $3 * interval '1 minute')`,
    [shop, clientId, minutes],
  );

async function minutesToRead(shop: string) {
  const { rows } = await pool.query<{ minutes: number }>(
    `select round(extract(epoch from next_read_at - now()) / 60)::int as minutes
     from shopify_billing where shop = $1`,
    [shop],
  );
  return rows[0]?.minutes;
}

it("does not read a plan that a different server takes at the same moment", async () => {
  const { shop } = await addShop();
  await addRead(shop, 0);
  const different = await pool.connect();
  let stop: (() => Promise<void>) | undefined;
  try {
    await different.query("begin");
    await different.query(
      "update shopify_billing set next_read_at = now() + interval '5 minutes' where shop = $1",
      [shop],
    );
    stop = startBackground();
    // This server saw that the plan is due, and waits for the row.
    await vi.waitFor(async () => {
      const { rowCount } = await pool.query(
        "select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
      );
      expect(rowCount).toBe(1);
    }, 10_000);
    await different.query("commit");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(asked).toEqual([]);
  } finally {
    different.release(true);
    await stop?.();
  }
});

it("keeps the newer answer when an older one of a different server comes later", async () => {
  const { shop, storeId } = await addShop();
  const billing = makeBilling();
  const first = makeBilling().open({ clientId, shop });
  const old = await answer(0);
  const second = billing.open({ clientId, shop });
  (await answer(1))(active("New"));
  await second;
  expect(await billing.read(storeId)).toMatchObject({ state: "active", plan: "New" });
  old(null);
  await first;
  expect(await billing.read(storeId)).toMatchObject({ state: "active", plan: "New" });
});

it("shows the new plan when the read ends during the question of the page", async () => {
  const { shop, storeId } = await addShop();
  const own = new Pool({ connectionString: database.url });
  onTestFinished(() => own.end());
  const billing = makeBilling(own);
  const first = billing.open({ clientId, shop });
  (await answer(0))(active("Old"));
  await first;
  await billing.open({ clientId, shop });
  const giveNew = await answer(1);

  const query = own.query.bind(own) as (...question: unknown[]) => Promise<unknown>;
  let end = () => {};
  const isSaved = new Promise<void>((resolve) => {
    end = resolve;
  });
  vi.spyOn(own, "query").mockImplementationOnce(async (...question: unknown[]) => {
    const rows = await query(...question);
    await isSaved;
    return rows;
  });
  const page = billing.read(storeId);
  giveNew(active("New"));
  await vi.waitFor(async () => {
    const { rows } = await pool.query("select name from store_plan where store_id = $1", [storeId]);
    expect(rows).toEqual([{ name: "New" }]);
  }, 10_000);
  // The work after the save ends too.
  await new Promise((resolve) => setTimeout(resolve, 200));
  end();
  expect(await page).toMatchObject({ plan: "New" });
});

it("saves no answer for an app that is not installed", async () => {
  const { shop, storeId } = await addShop();
  const opening = makeBilling().open({ clientId, shop });
  const give = await answer(0);
  await pool.query(
    "update shopify_installation set tokens = null, access_expires_at = null where shop = $1",
    [shop],
  );
  give(active("New"));
  await opening;
  const { rows } = await pool.query("select from store_plan where store_id = $1", [storeId]);
  expect(rows).toEqual([]);
});

it("lets the openings and the background take turns", async () => {
  const early = [];
  for (let count = 0; count < 6; count++) early.push((await addShop()).shop);
  const due = [(await addShop()).shop, (await addShop()).shop];
  askShop.mockRejectedValue(new ShopifyError("fault", 503));
  const billing = makeBilling();
  const openings = early.map((shop) => billing.open({ clientId, shop }));
  await vi.waitFor(async () => {
    const { rows } = await pool.query("select count(*)::int as openings from shopify_billing");
    expect(rows).toEqual([{ openings: early.length }]);
  }, 10_000);
  for (const shop of due) await addRead(shop, 0);
  const stop = startBackground(billing);
  await vi.waitFor(() => expect(asked.length).toBe(early.length + due.length), 15_000);
  const [first = 0, second = 0] = due.map((shop) => asked.indexOf(shop)).sort((a, b) => a - b);
  // A background read does not wait for all openings, and after each opening comes one of them at most.
  expect(first).toBeLessThan(early.length);
  expect(second - first).toBeGreaterThan(1);
  await Promise.all([stop(), ...openings]);
});

it("continues with the next store, and stops, while a store gets no new token", async () => {
  const silent = await addShop();
  const next = await addShop();
  await addRead(silent.shop, -60);
  await addRead(next.shop, 0);
  askShop.mockReturnValue(new Promise(() => {}));
  const stop = startBackground();
  await vi.waitFor(() => expect(asked).toEqual([silent.shop, next.shop]), 10_000);
  const late = new Promise((resolve) => setTimeout(resolve, 1000, "late"));
  expect(await Promise.race([stop(), late])).toBeUndefined();
});

it("lets a person wait 4 seconds at most", async () => {
  const { shop } = await addShop();
  const opening = makeBilling().open({ clientId, shop });
  await answer(0);
  // The wait starts before the question, so a slow computer makes this time only longer.
  const late = new Promise((resolve) => setTimeout(resolve, 4700, "late"));
  expect(await Promise.race([opening, late])).toBeUndefined();
});

it("starts no waiting read after the stop, and does not wait for it", async () => {
  const { shop } = await addShop();
  askShop.mockReturnValue(new Promise(() => {}));
  const billing = makeBilling();
  const opening = billing.open({ clientId, shop });
  await vi.waitFor(() => expect(asked.length).toBe(1), 10_000);
  await pool.query("update shopify_billing set next_read_at = now() where shop = $1", [shop]);
  const stop = startBackground(billing);
  // The background took the store again, and waits for the end of the first read.
  await vi.waitFor(async () => expect(await minutesToRead(shop)).toBe(5), 4000);
  const late = new Promise((resolve) => setTimeout(resolve, 1000, "late"));
  expect(await Promise.race([stop(), late])).toBeUndefined();
  await opening;
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(asked.length).toBe(1);
});

it.each([
  ["Shopify refuses the shop", new ShopifyError("refused", 402), 360],
  ["the app has no access", new NoAccessError("no access"), 360],
  ["Shopify has a fault", new ShopifyError("fault", 503), 5],
])("waits long enough when %s, but not for an opening", async (_, error, minutes) => {
  const { shop } = await addShop();
  askShop.mockRejectedValue(error);
  const billing = makeBilling();
  await billing.open({ clientId, shop });
  expect(await minutesToRead(shop)).toBe(minutes);
  await billing.open({ clientId, shop });
  expect(asked.length).toBe(2);
});

it.each([
  ["some minutes", 10, 5],
  ["hours", 120, 360],
])("looks for the next state when the end was %s ago", async (_, ago, minutes) => {
  const { shop } = await addShop();
  const opening = makeBilling().open({ clientId, shop });
  const trialEndsAt = new Date(Date.now() - ago * 60_000).toISOString();
  (await answer(0))({ ...active("Old"), trialEndsAt, currentBillingCycle: null });
  await opening;
  expect(await minutesToRead(shop)).toBe(minutes);
});

it("does not wait long when only the Partner API refuses", async () => {
  const { shop } = await addShop();
  const opening = makeBilling().open({ clientId, shop });
  (await answer(0))(null, 403);
  await opening;
  expect(await minutesToRead(shop)).toBe(5);
});

it("starts one read for all openings that come during a read of the store, and after its end", async () => {
  const { shop, storeId } = await addShop();
  const billing = makeBilling();
  const open = () => billing.open({ clientId, shop });
  const first = open();
  const giveOld = await answer(0);
  const others = [open(), open(), open()];
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(answers.length).toBe(1);
  giveOld(null);
  await first;
  (await answer(1))(active("New"));
  // They end with this read, and not after the longest wait.
  const late = new Promise((resolve) => setTimeout(resolve, 1500, "late"));
  expect(await Promise.race([Promise.all(others), late])).not.toBe("late");
  expect(await billing.read(storeId)).toMatchObject({ plan: "New" });
  expect(answers.length).toBe(2);
});

it.each([
  ["5 minutes after an opening", true, 5],
  ["6 hours after a read in the background", false, 360],
])("asks again for a plan that is absent %s", async (_, isOpening, minutes) => {
  const { shop } = await addShop();
  const billing = makeBilling();
  let stop: (() => Promise<void>) | undefined;
  const opening = isOpening && billing.open({ clientId, shop });
  if (!isOpening) {
    await addRead(shop, 0);
    stop = startBackground(billing);
  }
  (await answer(0))(null);
  await opening;
  await vi.waitFor(async () => {
    const { rowCount } = await pool.query(
      "select from shopify_billing where shop = $1 and subscription is not null",
      [shop],
    );
    expect(rowCount).toBe(1);
  }, 10_000);
  expect(await minutesToRead(shop)).toBe(minutes);
  await stop?.();
});

/** The table as it was before the stop existed. */
async function removeStops(client: PoolClient) {
  await client.query(`
    alter table shopify_billing drop column stops_at;
    delete from migration where name like '%0013_stop_without_plan.sql'`);
}

it("gives a store the full time when an older version saved that it has no plan", async () => {
  const [without, paying] = [await addShop(), await addShop()];
  const client = await pool.connect();
  try {
    await removeStops(client);
    for (const [shop, state] of [
      [without.shop, "none"],
      [paying.shop, "active"],
    ]) {
      await client.query(
        `insert into shopify_billing values ($1, $2, 'paid-app', $3, now(), now() + interval '1 h')`,
        [shop, clientId, JSON.stringify({ state, handle: "Old" })],
      );
    }
  } finally {
    client.release();
  }
  await migrate(pool, migrations);
  const billing = makeBilling();
  const stopsAt = async () => {
    const state = await billing.read(without.storeId);
    return state.state === "none" && !state.isStopped ? Date.parse(state.stopsAt) : 0;
  };
  const end = await stopsAt();
  expect((end - Date.now()) / 86_400_000).toBeCloseTo(14, 2);
  const opening = billing.open({ clientId, shop: without.shop });
  (await answer(0))(null);
  await opening;
  expect(await stopsAt()).toBe(end);
  expect(await billing.read(paying.storeId)).toMatchObject({ state: "active", plan: "Old" });
});

async function stopNow() {
  const { shop, storeId } = await addShop();
  const opening = makeBilling().open({ clientId, shop });
  (await answer(answers.length))(null);
  await opening;
  expect(await isStopped(storeId)).toBe(true);
  return { shop, storeId };
}
async function isStopped(storeId: string) {
  const { rows } = await pool.query("select paused_at from store where id = $1", [storeId]);
  return rows[0]?.paused_at !== null;
}
const addApp = (shop: string, { hasAccess = true } = {}) =>
  pool.query(
    `insert into shopify_installation (shop, client_id, tokens, access_expires_at, scopes,
       scopes_at, confirmed_at)
     values ($1, 'custom', $2, case when $2::bytea is not null then now() end, '{}', now(), now())`,
    [shop, hasAccess ? "" : null],
  );
/** As the server does it at an uninstall. */
async function uninstall(shop: string, paidApp: PaidApp | undefined) {
  await pool.query(
    "update shopify_installation set tokens = null, access_expires_at = null where shop = $1 and client_id = $2",
    [shop, clientId],
  );
  await inTransaction(pool, (client) => forgetPlan(client, { shop, clientId }, paidApp));
}
const paidAppOf = (clientId: string): PaidApp => ({
  clientId,
  partner: { id: "1", token: "hidden" },
  plans,
});

it("ends only the stops for which the present paid app is not the reason", async () => {
  const { shop, storeId } = await stopNow();
  await endOldStops(pool, clientId);
  expect([await isStopped(storeId), await minutesToRead(shop)]).toEqual([true, 5]);
  // A different app does not replace the plan while the paid app is there.
  await addApp(shop);
  await endOldStops(pool, clientId);
  expect(await isStopped(storeId)).toBe(true);
  // For a server with a different paid app, the row of this one counts for nothing.
  await endOldStops(pool, "different");
  expect([await isStopped(storeId), await minutesToRead(shop)]).toEqual([false, 0]);
});

it("ends each stop of this connector on a server without a paid app, and no other one", async () => {
  const { storeId } = await stopNow();
  const other = await createCatalog(pool).createStore({ defaultLocale: "en" });
  await pool.query("update store set paused_at = now() where id = $1", [other]);
  await endOldStops(pool, undefined);
  expect([await isStopped(storeId), await isStopped(other)]).toEqual([false, true]);
});

it("keeps a stop after an uninstall until a different app has access", async () => {
  const { shop, storeId } = await stopNow();
  await addApp(shop, { hasAccess: false });
  await uninstall(shop, paidAppOf(clientId));
  await endOldStops(pool, clientId);
  expect(await isStopped(storeId)).toBe(true);
  await pool.query(
    "update shopify_installation set tokens = '', access_expires_at = now() where shop = $1 and client_id = 'custom'",
    [shop],
  );
  await endOldStops(pool, clientId);
  expect(await isStopped(storeId)).toBe(false);
});

it("keeps a stop during a new installation until the first answer", async () => {
  const { shop, storeId } = await stopNow();
  await uninstall(shop, paidAppOf(clientId));
  await pool.query(
    "update shopify_installation set tokens = '', access_expires_at = now() where shop = $1",
    [shop],
  );
  const billing = makeBilling();
  const opening = billing.open({ clientId, shop });
  const give = await answer(answers.length);
  await endOldStops(pool, clientId);
  expect(await isStopped(storeId)).toBe(true);
  give(active("New"));
  await opening;
  expect(await isStopped(storeId)).toBe(false);
});

it.each([
  ["the same settings", paidAppOf(clientId)],
  ["a different paid app", paidAppOf("different")],
  ["no paid app", undefined],
])("ends a stop at the uninstall when a different app has access, with %s", async (_, paidApp) => {
  const { shop, storeId } = await stopNow();
  await addApp(shop);
  await uninstall(shop, paidApp);
  expect(await isStopped(storeId)).toBe(false);
});

it("waits for no lock when it ends the stops", async () => {
  const [withPlan, withStore] = [await stopNow(), await stopNow()];
  const saving = await pool.connect();
  try {
    // The save of an answer locks the plan first, and then the store.
    await saving.query("begin");
    await saving.query("update shopify_billing set read_at = now() where shop = $1", [
      withPlan.shop,
    ]);
    await saving.query("update store set paused_at = now() where id = $1", [withStore.storeId]);
    const late = new Promise((resolve) => setTimeout(resolve, 2000, "late"));
    expect(await Promise.race([endOldStops(pool, undefined), late])).not.toBe("late");
    expect(await isStopped(withPlan.storeId)).toBe(false);
    await saving.query("update store set paused_at = now() where id = $1", [withPlan.storeId]);
    await saving.query("commit");
  } finally {
    saving.release(true);
  }
  // The next look finds the stops that were locked.
  const both = () => Promise.all([withPlan, withStore].map(({ storeId }) => isStopped(storeId)));
  expect(await both()).toEqual([true, true]);
  await endOldStops(pool, undefined);
  expect(await both()).toEqual([false, false]);
});

/** The opening starts on a server with a clock that is 30 seconds ahead. */
async function openAhead(shop: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30_000 });
  onTestFinished(() => void vi.useRealTimers());
  const opening = makeBilling().open({ clientId, shop });
  const give = await answer(answers.length);
  vi.useRealTimers();
  return { opening, give };
}

it("saves a plan after an answer to a server with a clock that is ahead", async () => {
  const { shop, storeId } = await addShop();
  const first = await openAhead(shop);
  first.give(null);
  await first.opening;
  expect(await isStopped(storeId)).toBe(true);
  const billing = makeBilling();
  const second = billing.open({ clientId, shop });
  (await answer(1))(active("New"));
  await second;
  expect(await billing.read(storeId)).toMatchObject({ state: "active", plan: "New" });
  expect(await isStopped(storeId)).toBe(false);
});

it("keeps the newer answer when an older one comes to a server with a clock that is ahead", async () => {
  const { shop, storeId } = await addShop();
  const first = await openAhead(shop);
  const billing = makeBilling();
  const second = billing.open({ clientId, shop });
  (await answer(1))(active("New"));
  await second;
  first.give(null);
  await first.opening;
  expect(await billing.read(storeId)).toMatchObject({ state: "active", plan: "New" });
});

it("keeps the newer answer when the save of an older one must wait", async () => {
  const { shop, storeId } = await addShop();
  const opening = makeBilling().open({ clientId, shop });
  const giveOld = await answer(0);
  const different = await pool.connect();
  try {
    await different.query("begin");
    await different.query("select from shopify_billing where shop = $1 for update", [shop]);
    giveOld(null);
    await vi.waitFor(async () => {
      const { rowCount } = await pool.query(
        "select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
      );
      expect(rowCount).toBe(1);
    }, 10_000);
    // The time of this answer is after the start of the transaction that waits.
    await different.query(
      `update shopify_billing set read_at = clock_timestamp(),
         subscription = '{"state":"active","handle":"New"}' where shop = $1`,
      [shop],
    );
    await different.query("commit");
  } finally {
    different.release(true);
  }
  await opening;
  expect(await makeBilling().read(storeId)).toMatchObject({ state: "active", plan: "New" });
});

it("replaces an answer that an older version saved with a time in the future", async () => {
  const { shop, storeId } = await stopNow();
  await pool.query("update shopify_billing set read_at = now() + interval '30 seconds'");
  const billing = makeBilling();
  const opening = billing.open({ clientId, shop });
  (await answer(answers.length))(active("New"));
  await opening;
  expect(await billing.read(storeId)).toMatchObject({ state: "active", plan: "New" });
  expect(await isStopped(storeId)).toBe(false);
});

it("tells about a stop also while Shopify did not tell the plan", async () => {
  const { shop, storeId } = await stopNow();
  await uninstall(shop, paidAppOf(clientId));
  await pool.query(
    "update shopify_installation set tokens = '', access_expires_at = now() where shop = $1",
    [shop],
  );
  askShop.mockRejectedValue(new ShopifyError("fault", 503));
  const billing = makeBilling();
  await billing.open({ clientId, shop });
  expect(await billing.read(storeId)).toEqual({ state: "unknown", isStopped: true });
  const running = await addShop();
  expect(await billing.read(running.storeId)).toEqual({ state: "unknown" });
});

it("tries again after 5 minutes when an opening fails after an answer in the background", async () => {
  const { shop } = await addShop();
  await addRead(shop, 0);
  const stop = startBackground();
  const giveBackground = await answer(0);
  const opening = makeBilling().open({ clientId, shop });
  const giveOpening = await answer(1);
  giveBackground(null);
  await vi.waitFor(async () => expect(await minutesToRead(shop)).toBe(360), 10_000);
  giveOpening(null, 503);
  await opening;
  expect(await minutesToRead(shop)).toBe(5);
  await stop();
});

it("gives no time to a store whose different app is gone", async () => {
  const { shop, storeId } = await addShop();
  await addApp(shop, { hasAccess: false });
  const opening = makeBilling().open({ clientId, shop });
  (await answer(0))(null);
  await opening;
  expect(await isStopped(storeId)).toBe(true);
});
