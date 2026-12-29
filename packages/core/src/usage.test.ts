import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { createCatalog, createUsage, migrate, type StoreId } from "./index.ts";

let database: TestDatabase;
let pool: Pool;
let store: StoreId;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});
beforeEach(async () => {
  await pool.query("delete from store");
  store = await newStore();
});
afterEach(() => {
  vi.useRealTimers();
});

const newStore = () => createCatalog(pool).createStore({ defaultLocale: "en" });
const setTime = (time: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(time) });
const searchesOf = async (storeId = store) =>
  (await createUsage(pool).read(storeId)).months.map(({ month, searches }) => [month, searches]);

it("adds the counts of all servers, and saves each one only one time", async () => {
  setTime("2027-01-05T10:00:00Z");
  const servers = [createUsage(pool), createUsage(pool)];
  for (const { count } of servers) {
    count(store, "searches");
    count(store, "searches");
    count(store, "collections");
    count(store, "suggestions");
  }
  await Promise.all(servers.map(({ save }) => save()));
  await Promise.all(servers.map(({ save }) => save()));
  expect(await createUsage(pool).read(store)).toEqual({
    products: 0,
    months: [{ month: "2027-01", searches: 4, collections: 2, suggestions: 2 }],
  });
});

it("counts a search for the month in UTC in which it occurred", async () => {
  const usage = createUsage(pool);
  setTime("2026-12-31T23:59:59.999Z");
  usage.count(store, "searches");
  setTime("2027-01-01T00:00:00Z");
  usage.count(store, "searches");
  usage.count(store, "searches");
  await usage.save();
  expect(await searchesOf()).toEqual([
    ["2027-01", 2],
    ["2026-12", 1],
  ]);
});

it("gives the last 12 months", async () => {
  await pool.query(
    `insert into store_usage
     select $1, date '2025-01-01' + interval '1 month' * number, number, 0, 0
     from generate_series(1, 14) as number`,
    [store],
  );
  const months = await searchesOf();
  expect(months).toHaveLength(12);
  expect(months[0]).toEqual(["2026-03", 14]);
  expect(months.at(-1)).toEqual(["2025-04", 3]);
});

it("forgets the count of a deleted store, and saves the others", async () => {
  const usage = createUsage(pool);
  const deleted = await newStore();
  usage.count(deleted, "searches");
  usage.count(store, "searches");
  await createCatalog(pool).deleteStore(deleted);
  await usage.save();
  expect((await searchesOf()).map(([, searches]) => searches)).toEqual([1]);
  expect((await pool.query("select from store_usage")).rowCount).toBe(1);
});

it("does not wait for a store that a different transaction locked, and saves it later", async () => {
  const usage = createUsage(pool);
  const locked = await newStore();
  usage.count(locked, "searches");
  usage.count(store, "searches");
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select from store where id = $1 for update", [locked]);
    await usage.save();
    expect(await searchesOf()).toHaveLength(1);
    expect(await searchesOf(locked)).toEqual([]);
  } finally {
    await client.query("rollback");
    client.release();
  }
  usage.count(locked, "searches");
  await usage.save();
  expect((await searchesOf(locked)).map(([, searches]) => searches)).toEqual([2]);
  expect((await searchesOf()).map(([, searches]) => searches)).toEqual([1]);
});

it("keeps the count while it gets no connection", async () => {
  const small = new Pool({ connectionString: database.url, max: 1, connectionTimeoutMillis: 100 });
  const usage = createUsage(small);
  usage.count(store, "searches");
  const client = await small.connect();
  await expect(usage.save()).rejects.toThrow();
  client.release();
  await usage.save();
  await small.end();
  expect((await searchesOf()).map(([, searches]) => searches)).toEqual([1]);
});

it("does not count two times when the answer of the database is lost", async () => {
  const usage = createUsage(pool);
  usage.count(store, "searches");
  const connect = vi.spyOn(pool, "connect").mockImplementationOnce(async () => {
    connect.mockRestore();
    const client = await pool.connect();
    const query = client.query.bind(client);
    vi.spyOn(client, "query").mockImplementationOnce(async (...all: unknown[]) => {
      await (query as (...all: unknown[]) => Promise<unknown>)(...all);
      throw new Error("Connection terminated unexpectedly");
    });
    return client;
  });
  await expect(usage.save()).rejects.toThrow("Connection terminated");
  await usage.save();
  expect((await searchesOf()).map(([, searches]) => searches)).toEqual([1]);
});
