import { randomUUID } from "node:crypto";
import { createCatalog, migrate } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import type { Graphql } from "./api.ts";
import { createBilling } from "./billing.ts";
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
afterEach(async () => {
  vi.unstubAllGlobals();
  await pool.query("delete from store");
});

const ids = {
  shop: { id: "gid://shopify/Shop/1" },
  currentAppInstallation: { app: { id: "gid://shopify/App/1", handle: "paid-app" } },
};
const askShop = vi.fn(async () => ids);
const makeBilling = () =>
  createBilling(
    pool,
    () => askShop as unknown as Graphql,
    { clientId, partner: { id: "1", token: "hidden" }, plans: new Map() },
    () => {},
  );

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

it("does not read a plan that a different server takes at the same moment", async () => {
  const { shop } = await addShop();
  await pool.query("insert into shopify_billing (shop, next_read_at) values ($1, now())", [shop]);
  askShop.mockClear();
  const different = await pool.connect();
  const stop = new AbortController();
  let work: Promise<void> | undefined;
  try {
    await different.query("begin");
    await different.query(
      "update shopify_billing set next_read_at = now() + interval '5 minutes' where shop = $1",
      [shop],
    );
    work = makeBilling().run({ signal: stop.signal, log: () => {} });
    // This server saw that the plan is due, and waits for the row.
    await vi.waitFor(async () => {
      const { rowCount } = await pool.query(
        "select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
      );
      expect(rowCount).toBe(1);
    }, 10_000);
    await different.query("commit");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(askShop).not.toHaveBeenCalled();
  } finally {
    different.release(true);
    stop.abort();
    await work;
  }
});

it("keeps the newer answer when an older one comes later", async () => {
  const { shop, storeId } = await addShop();
  const answers: ((subscription: object | null) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    () =>
      new Promise<Response>((resolve) => {
        answers.push((activeSubscription) =>
          resolve(Response.json({ data: { activeSubscription } })),
        );
      }),
  );
  const billing = makeBilling();
  const first = billing.open({ clientId, shop });
  await vi.waitFor(() => expect(answers.length).toBe(1), 10_000);
  const second = billing.open({ clientId, shop });
  await vi.waitFor(() => expect(answers.length).toBe(2), 10_000);

  const renewsAt = new Date(Date.now() + 86_400_000).toISOString();
  answers[1]?.({
    cancelAtEndOfCycle: false,
    trialEndsAt: null,
    currentBillingCycle: { endTime: renewsAt },
    items: [{ handle: "new" }],
    pendingUpdate: null,
  });
  await second;
  expect(await billing.read(storeId)).toMatchObject({ state: "active", renewsAt });
  answers[0]?.(null);
  await first;
  expect(await billing.read(storeId)).toMatchObject({ state: "active", renewsAt });
});
