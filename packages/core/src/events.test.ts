import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { avoidMidnight } from "../../../tests/acceptance/midnight.ts";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createCatalog,
  createEvents,
  createReports,
  type Events,
  findFullStores,
  migrate,
  type StoreId,
  UnknownStoreError,
} from "./index.ts";

let database: TestDatabase;
let pool: Pool;
let events: Events;
let store: StoreId;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  events = createEvents(pool, 200_000);
  store = await createCatalog(pool).createStore({ defaultLocale: "en" });
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

beforeEach(() => avoidMidnight(10_000), 20_000);

const newVisit = () => ({ session: randomUUID(), market: "uk" });
const searchFor = (text: string, total = 0) => {
  return { id: randomUUID(), type: "search", text, locale: "en", total } as const;
};

it.each([
  ["Linen  SHIRT", 0, "linen shirt"],
  ["size 38 - 40", 0, "size 38 - 40"],
  ["ann@example.com", 9, null],
  ["ann @ example", 0, null],
  ["07946 095 812", 0, null],
  ["+49 (30) 901-820", 0, null],
  ["12/05/1980", 0, null],
  ["123456", 0, "123456"],
  ["1234567", 0, null],
  ["205/55 r16 91v", 0, "205/55 r16 91v"],
  // The digits and the signs of other keyboards.
  ["٠٧٩٤٦٠٩٥٨١٢", 0, null],
  ["०७९४६०९५८१२", 0, null],
  ["０７９４６０９５８１２", 0, null],
  ["07946–095–812", 0, null],
  ["07946_095·812", 0, null],
  ["0\u200b7\u202a9\u202c4\u200b6\u200b0\u200b9", 0, null],
  ["ann＠example.com", 9, null],
  // Each digit is an emoji of a key.
  [[..."0794609"].map((digit) => `${digit}\ufe0f\u20e3`).join(""), 0, null],
  ["5012345678900", 1, "5012345678900"],
])("keeps the text %j with %i products as %j", async (text, total, kept) => {
  const visit = newVisit();
  await events.save(store, visit, [searchFor(text, total)]);
  const { rows } = await pool.query("select text from event where session = $1", [visit.session]);
  expect(rows).toEqual([{ text: kept }]);
});

it("does not keep a long number when the products have only the other words", async () => {
  const visit = newVisit();
  await events.save(store, visit, [{ ...searchFor("linen 07946 095 812", 3), partial: true }]);
  const { rows } = await pool.query("select text, partial from event where session = $1", [
    visit.session,
  ]);
  expect(rows).toEqual([{ text: null, partial: true }]);
});

it("refuses the events of a store that does not exist", async () => {
  const save = events.save(randomUUID() as StoreId, newVisit(), [searchFor("hat")]);
  await expect(save).rejects.toThrow(UnknownStoreError);
});

/**
 * Starts the work while the deletion of a store waits in the middle for one event of the store. The
 * deletion already has a lock of the store then.
 */
async function duringDeletion(
  work: (store: StoreId) => Promise<unknown>,
  deleteStore: (store: StoreId) => Promise<unknown> = createCatalog(pool).deleteStore,
) {
  const catalog = createCatalog(pool);
  const deleted = await catalog.createStore({ defaultLocale: "en" });
  await events.save(deleted, newVisit(), [searchFor("hat")]);
  await createReports(pool).refresh();
  await events.save(deleted, newVisit(), [searchFor("hat"), searchFor("coat")]);
  const waiting = async (count: number) => {
    const { rowCount } = await pool.query(
      `select from pg_stat_activity
       where wait_event_type = 'Lock' and datname = current_database()`,
    );
    expect(rowCount).toBe(count);
  };
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select from event where store_id = $1 for update", [deleted]);
    const deletion = deleteStore(deleted);
    await vi.waitFor(() => waiting(1));
    const working = work(deleted);
    // The work waits too, or it ends without a wait.
    await Promise.race([working.catch(() => {}), vi.waitFor(() => waiting(2))]);
    await client.query("commit");
    const [first, second] = await Promise.allSettled([deletion, working]);
    expect(first).toMatchObject({ status: "fulfilled" });
    expect((await catalog.listStores()).map(({ id }) => id)).not.toContain(deleted);
    return second;
  } finally {
    client.release();
  }
}

it("refuses the events of a store during its deletion, and does not stop the deletion", async () => {
  const result = await duringDeletion((id) => events.save(id, newVisit(), [searchFor("hat")]));
  expect(result).toEqual({ status: "rejected", reason: expect.any(UnknownStoreError) });
});

it("does not stop the deletion of a store with a count of the reports", async () => {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const result = await duringDeletion(() => createReports(pool, { log }).refresh());
  expect(result).toEqual({ status: "fulfilled", value: undefined });
  expect(lines).toEqual([]);
});

it("keeps nothing of a store that an older server deletes during its count, and counts the others", async () => {
  // This server does not know the lock of the count for one store.
  const deleteAsBefore = (id: StoreId) =>
    pool.query(
      `with locked as materialized (
         select pg_advisory_xact_lock_shared(hashtextextended('all', 5))
       ), deleted as (
         delete from store using locked where id = $1 returning id
       ) insert into deleted_store select id from deleted`,
      [id],
    );
  const other = await createCatalog(pool).createStore({ defaultLocale: "en" });
  // The stores with fewer events come first.
  await events.save(
    other,
    newVisit(),
    Array.from({ length: 9 }, () => searchFor("after")),
  );
  const lines: string[] = [];
  let deleted = "";
  await duringDeletion((id) => {
    deleted = id;
    return createReports(pool, { log: (line) => lines.push(line) }).refresh();
  }, deleteAsBefore);
  expect(lines).toEqual([`The server did not count the searches of store ${deleted}: 40P01`]);
  const counted = "select sum(searches)::int as searches from search_total where store_id = $1";
  expect((await pool.query(counted, [deleted])).rows).toEqual([{ searches: null }]);
  expect((await pool.query(counted, [other])).rows).toEqual([{ searches: 1 }]);
});

it("does not wait for the events of a store during its deletion to delete the old ones", async () => {
  const [first, second] = [newVisit(), newVisit()];
  for (const visit of [first, second]) {
    await events.save(store, visit, [searchFor("old")]);
    await pool.query("update event set at = now() - interval '91 days' where session = $1", [
      visit.session,
    ]);
  }
  const count = async ({ session }: typeof first) =>
    (await pool.query("select from event where session = $1", [session])).rowCount;
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select from event where session = $1 for update", [first.session]);
    await events.forgetOld();
    expect([await count(first), await count(second)]).toEqual([1, 0]);
    await client.query("commit");
  } finally {
    client.release();
  }
  await events.forgetOld();
  expect(await count(first)).toBe(0);
});

it("starts a new count on the next day, and forgets a full day only after one more day", async () => {
  const full = await createCatalog(pool).createStore({ defaultLocale: "en" });
  const save = (limited: Events, count: number) =>
    limited.save(
      full,
      newVisit(),
      Array.from({ length: count }, () => searchFor("hat")),
    );
  const nextDay = () =>
    pool.query("update event_day set day = day - 1 where store_id = $1", [full]);
  const first = createEvents(pool, 3);
  expect(await save(first, 3)).toBe(0);
  expect((await findFullStores(pool)).has(full), "it lost no event").toBe(false);
  const waitS = await save(first, 1);
  expect(waitS).toBeGreaterThan(0);
  expect(waitS).toBeLessThanOrEqual(86_400);
  expect((await findFullStores(pool)).has(full)).toBe(true);
  // A server with a higher limit accepts more events of the same day.
  expect(await save(createEvents(pool, 4), 1)).toBe(0);
  expect(await save(createEvents(pool, 4), 1)).toBeGreaterThan(0);

  await nextDay();
  expect(await save(createEvents(pool, 3), 3)).toBe(0);
  expect((await findFullStores(pool)).has(full)).toBe(true);
  await nextDay();
  expect((await findFullStores(pool)).has(full)).toBe(false);
});

it("uses the database one time for a full store, and again on the next day", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  try {
    const query = vi.fn(async () => ({ rows: [{ waitS: 60 }] }));
    const limited = createEvents({ query } as unknown as Pool, 3);
    for (let count = 0; count < 5; count++) {
      expect(await limited.save(store, newVisit(), [searchFor("hat")])).toBe(60);
    }
    expect(query).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    await limited.save(store, newVisit(), [searchFor("hat")]);
    expect(query).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("deletes all old events, also when they need more than one group", async () => {
  const visit = newVisit();
  await events.save(store, visit, [searchFor("new")]);
  await pool.query(
    `insert into event (store_id, id, line, at, session, market_id, type)
     select $1, gen_random_uuid(), 0, now() - interval '91 days', $2, 'uk', 'search'
     from generate_series(1, 25000)`,
    [store, visit.session],
  );
  // Two servers can do this at the same time.
  await Promise.all([events.forgetOld(), events.forgetOld()]);
  const { rows } = await pool.query("select text from event where session = $1", [visit.session]);
  expect(rows).toEqual([{ text: "new" }]);
});

it.each([
  ["GBP", "GBP"],
  // Shopify has these ones, and the list of Node does not.
  ["JEP", "JEP"],
  ["VED", "VED"],
  ["XXX", "XXX"],
  ["USDC", "XXX"],
  ["QQQ", "XXX"],
])("keeps an order in %s with the currency %s", async (currency, kept) => {
  const visit = newVisit();
  const products = [{ product: "1", quantity: 1, amount: "20.5" }];
  await events.save(store, visit, [{ id: randomUUID(), type: "order", currency, products }]);
  const { rows } = await pool.query("select currency, amount from event where session = $1", [
    visit.session,
  ]);
  expect(rows).toEqual([{ currency: kept, amount: "20.5" }]);
});
