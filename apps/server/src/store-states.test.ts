import { createCatalog, migrate, type Product, type StoreId } from "@primrow/core";
import { SearchEngineError } from "@primrow/search";
import { migrations } from "@primrow/shopify";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { readStoreStates } from "./store-states.ts";
import { formatStores } from "./store-table.ts";

const VERSION = 9;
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
beforeEach(() => pool.query("delete from store"));

type Index = { version?: number; isDamaged?: boolean; others?: string[] };

async function read(indexes: Map<string, Index>) {
  const { stores, engineError } = await readStoreStates(pool, {
    readIndexes: async () =>
      new Map(
        [...indexes].map(([id, { version, others = [] }]) => [
          id as StoreId,
          { ...(version !== undefined && { live: { name: `index-${id}`, version } }), others },
        ]),
      ),
    listDamagedIndexes: async () =>
      [...indexes].filter(([, { isDamaged }]) => isDamaged).map(([id]) => `index-${id}`),
  });
  expect(engineError).toBeUndefined();
  return (id: string) => {
    const [problem] = stores.find((store) => store.id === id)?.problems ?? [];
    return problem && [problem.code, problem.patienceMinutes];
  };
}
const newStore = () => createCatalog(pool).createStore({ defaultLocale: "en" });

it("finds each index that cannot answer", async () => {
  const ready = await newStore();
  const absent = await newStore();
  const old = await newStore();
  const newer = await newStore();
  const damaged = await newStore();
  const problemOf = await read(
    new Map<string, Index>([
      [ready, { version: VERSION }],
      [old, { version: VERSION - 1 }],
      [newer, { version: VERSION + 1 }],
      [damaged, { version: VERSION, isDamaged: true }],
      ["a store of a different database", { others: ["index"] }],
    ]),
  );
  expect(problemOf(ready)).toBeUndefined();
  expect(problemOf(absent)).toEqual(["index_absent", undefined]);
  expect(problemOf(old)).toEqual(["index_old", undefined]);
  expect(problemOf(newer)).toEqual(["index_newer", undefined]);
  expect(problemOf(damaged)).toEqual(["index_damaged", undefined]);
});

it("gives the servers one hour while they make new indexes", async () => {
  const [builds, waits, damaged] = [await newStore(), await newStore(), await newStore()];
  const indexes = new Map<string, Index>([
    [builds, { version: VERSION - 1, others: ["next"] }],
    [waits, { version: VERSION - 1 }],
    [damaged, { version: VERSION, isDamaged: true }],
  ]);
  const problemOf = await read(indexes);
  expect(problemOf(builds)).toEqual(["index_old", 60]);
  expect(problemOf(waits)).toEqual(["index_old", 60]);
  expect(problemOf(damaged)).toEqual(["index_damaged", undefined]);
});

it("finds changes that the index does not get, and expects more of them during an import", async () => {
  const [late, importing] = [await newStore(), await newStore()];
  const product: Product = {
    ...{ id: "1", title: { en: "Hat" }, description: { en: "" }, tags: [], images: [] },
    ...{ publishedIn: [], variants: [], metafields: {} },
  };
  for (const id of [late, importing]) {
    await createCatalog(pool).forStore(id).saveProducts([product]);
  }
  await pool.query("insert into shopify_shop values ('a.myshopify.com', $1)", [importing]);
  await pool.query(
    `insert into shopify_installation values ('a.myshopify.com', 'app', '', now(), '{}', now(), now(), now())`,
  );
  await pool.query(
    `insert into shopify_import (shop, client_id, run_id, started_at, attempts, next_attempt_at, state,
       next_import_at)
     values ('a.myshopify.com', 'app', gen_random_uuid(), now(), 0, now(), '{"step": "products"}',
       now() + interval '1 day')`,
  );
  const indexes = new Map([late, importing].map((id) => [id as string, { version: VERSION }]));
  const wait = (minutes: number) =>
    pool.query("update product_change set first_marked_at = now() - $1 * interval '1 minute'", [
      minutes,
    ]);

  await wait(9);
  expect((await read(indexes))(late)).toBeUndefined();
  await wait(11);
  // A later save does not make the wait shorter.
  await createCatalog(pool).forStore(late).saveProducts([product]);
  expect((await read(indexes))(late)).toEqual(["index_late", undefined]);
  expect((await read(indexes))(importing)).toBeUndefined();
  await wait(61);
  expect((await read(indexes))(importing)).toEqual(["index_late", undefined]);
});

it("gives no problem of an index when the engine does not answer", async () => {
  await newStore();
  const error = new SearchEngineError("timeout");
  const { stores, engineError } = await readStoreStates(pool, {
    readIndexes: () => Promise.reject(error),
    listDamagedIndexes: () => Promise.reject(error),
  });
  expect(engineError).toBe(error);
  expect(stores.map(({ problems }) => problems)).toEqual([[]]);
  expect(formatStores(stores)).toMatch(/good .* unknown$/);
  expect(formatStores([])).toBe("This server has no store");
});
