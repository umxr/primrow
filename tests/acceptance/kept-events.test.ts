// All stores together have a maximum number of events on the disk, and the reports lose nothing.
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
    MAX_EVENTS_PER_DAY: "1000",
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
  // An event needs the markets, which the import saves before the products.
  await vi.waitFor(async () => expect((await shop.get("search", { q: "snow" })).total).toBe(1), {
    timeout: 30_000,
    interval: 200,
  });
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
async function restart(settings?: Record<string, string>) {
  await server.crash();
  await server.start(settings);
}

it("deletes the oldest events of the largest store, and keeps all numbers of the reports", {
  timeout: TEST_MS,
}, async () => {
  const [large, small] = await Promise.all([newShop(), newShop()]);
  await addDays(large, 1500);
  await addDays(small, 100);
  // At its start, the server counts and deletes at the same time. When it deletes between the counts of
  // the two stores, only the small one has days that no count needs. So this start deletes nothing.
  await restart({ MAX_KEPT_EVENTS: String(10 * MAX) });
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
  // No report has the days of this store yet, so the server must not delete them, although it is large.
  const late = await newShop();
  await addDays(late, 1500);
  await restart();
  await vi.waitFor(async () => expect((await reportOf(late)).total.searches).toBe(DAYS * 1500), {
    timeout: 15_000,
    interval: 100,
  });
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

it("keeps the lines of ten full days for the reports of a store, and keeps the totals", {
  timeout: TEST_MS,
}, async () => {
  const [large, small] = await Promise.all([newShop(), newShop()]);
  // Each search has a different text. The even numbers have more searches than the others.
  const addLines = (shop: { id: string }, lines: number) =>
    database.run(
      `insert into search_total (store_id, day, market_id, text, searches)
       select '${shop.id}', (now() at time zone 'UTC')::date - day, 'uk',
              'text ' || day || '/' || number, 2 - number % 2
       from generate_series(2, 4) as day, generate_series(1, ${lines}) as number;
       insert into search_total (store_id, day, market_id, text, searches)
       select '${shop.id}', (now() at time zone 'UTC')::date, 'uk', 'today', 1`,
    );
  await Promise.all([addLines(large, 6000), addLines(small, 100)]);
  const before = [await reportOf(large), await reportOf(small)];
  expect(before.map(({ total }) => total.searches)).toEqual([27_001, 451]);

  await restart();
  const linesOf = async (shop: { id: string }) => {
    const lines = await database.run(
      `select count(*), count(*) filter (where searches = 2) from search_total
       where store_id = '${shop.id}' and text <> ''`,
    );
    return lines.trim();
  };
  await vi.waitFor(async () => expect(await linesOf(large)).toBe("10001|9000"), {
    timeout: 15_000,
    interval: 100,
  });
  expect(await linesOf(small)).toBe("301|150");
  const after = await reportOf(large);
  expect(after.total).toEqual(before[0]?.total);
  expect((after as unknown as { days: object[] }).days).toEqual(
    (before[0] as unknown as { days: object[] }).days,
  );
  expect(await reportOf(small)).toEqual(before[1]);
});
