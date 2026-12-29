import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { writeText } from "../../../tests/acceptance/letters.ts";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { createCatalog, migrate } from "./index.ts";

let database: TestDatabase;
let pool: Pool;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url, statement_timeout: 3000 });
  await migrate(pool);
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

it("compares the texts of each index byte by byte", async () => {
  // An index compares its texts at each write, and the order of a language can be very slow.
  const { rows } = await pool.query<{ column: string }>(
    `select distinct format('%s.%s', indrelid::regclass, attname) as column
     from pg_index
     join pg_attribute on attrelid = indrelid and attnum = any(indkey)
     join pg_class on pg_class.oid = indrelid and relnamespace = 'public'::regnamespace
     where attcollation <> 0 and attcollation <> '"C"'::regcollation and indrelid <> 'migration'::regclass
     order by 1`,
  );
  expect(rows).toEqual([]);
});

it("finds collections with titles in all scripts fast, and in the order of a dictionary", async () => {
  const store = createCatalog(pool).forStore(
    await createCatalog(pool).createStore({ defaultLocale: "en" }),
  );
  const collection = (id: string, title: string) => ({ id, title: { en: title }, productIds: [] });
  const names = ["Zebra", "ärmel", "apple", "Banana", "Éclair", "eagle"];
  await store.saveCollections(names.map((name) => collection(name, name)));
  const page = await store.findCollections({ page: 1, limit: 10 });
  expect(page.collections.map(({ title }) => title)).toEqual(
    // biome-ignore format: one line is easier to compare
    ["apple", "ärmel", "Banana", "eagle", "Éclair", "Zebra"],
  );

  await store.saveCollections(
    Array.from({ length: 300 }, (_, at) => collection(`${at}`, writeText(at))),
  );
  expect((await store.findCollections({ page: 1, limit: 10 })).total).toBe(306);
}, 20_000);
