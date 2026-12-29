// The events of all stores together cannot fill the disk of the server, and the reports lose nothing.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { avoidMidnight } from "./midnight.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

const TEST_MS = 60_000;
const MAX = 10_000;
const DAYS = 10;
const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [{ id: 1, title: "Snow shovel" }],
  collections: [],
};

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  let engine: { url: string };
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
    MAX_KEPT_EVENTS: String(MAX),
  });
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});
beforeEach(() => avoidMidnight(TEST_MS), 2 * TEST_MS);

async function newShop() {
  const shop = await installShop(server, shopify, `kept-${++shops}.myshopify.com`, STORE);
  const id = await database.run(
    `select store_id from shopify_shop where domain = '${shop.domain}'`,
  );
  return { ...shop, id: id.trim() };
}
/** The same number of searches on each of the last days before today. No report has them yet. */
async function addDays(shop: { id: string }, searches: number) {
  await database.run(
    `insert into event (store_id, id, line, at, session, market_id, type, text, locale, total)
     select '${shop.id}', gen_random_uuid(), 0,
            (((now() at time zone 'UTC')::date - day) + time '12:00') at time zone 'UTC',
            gen_random_uuid(), 'uk', 'search', 'lamp ' || day, 'en', 1
     from generate_series(1, ${DAYS}) as day, generate_series(1, ${searches});
     insert into event_day (store_id, day, saved, is_full, counted_at)
     select '${shop.id}', (now() at time zone 'UTC')::date - day, ${searches}, false,
            (((now() at time zone 'UTC')::date - day) + time '12:00') at time zone 'UTC'
     from generate_series(1, ${DAYS}) as day`,
  );
}
/** The number for each day that has events, the oldest day first. */
const eventsOf = async (shop: { id: string }) =>
  (
    await database.run(
      `select count(*) from event where store_id = '${shop.id}' group by at::date order by at::date`,
    )
  )
    .trim()
    .split("\n")
    .map(Number);
const reportOf = async (shop: Shop) =>
  (await shop.send("GET", "reports/searches")).json() as Promise<{
    total: { searches: number };
  }>;
/** The server counts the new events and deletes the old ones at its start. */
async function restart() {
  await server.crash();
  await server.start();
}

it("deletes the oldest events of the largest store, and keeps all numbers of the reports", {
  timeout: TEST_MS,
}, async () => {
  const [large, small] = await Promise.all([newShop(), newShop()]);
  await addDays(large, 1500);
  await addDays(small, 100);
  await restart();
  await vi.waitFor(
    async () => {
      expect((await reportOf(large)).total.searches).toBe(DAYS * 1500);
      expect((await reportOf(small)).total.searches).toBe(DAYS * 100);
    },
    { timeout: 15_000, interval: 100 },
  );
  const before = [await reportOf(large), await reportOf(small)];

  await restart();
  // 1000 events of the small store and 9000 of the large one are the maximum.
  await vi.waitFor(async () => expect(await eventsOf(large)).toEqual(Array(6).fill(1500)), {
    timeout: 15_000,
    interval: 100,
  });
  expect(await eventsOf(small)).toEqual(Array(DAYS).fill(100));

  const event = { id: randomUUID(), type: "search", text: "lamp", locale: "en", total: 1 };
  const body = { consent: true, session: randomUUID(), country: "GB", events: [event] };
  expect((await large.send("POST", "events", body)).status).toBe(204);
  await restart();
  await vi.waitFor(
    async () => expect((await reportOf(large)).total.searches).toBe(DAYS * 1500 + 1),
    { timeout: 15_000, interval: 100 },
  );
  // The new count did not count a deleted day again.
  const { days } = before[0] as unknown as { days: object[] };
  const after = (await reportOf(large)) as unknown as { days: object[] };
  expect(after.days.slice(0, -1)).toEqual(days.slice(0, -1));
  expect(await reportOf(small)).toEqual(before[1]);
});
