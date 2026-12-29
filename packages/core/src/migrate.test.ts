import { cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { migrate } from "./migrate.ts";

let database: TestDatabase;
const pools: Pool[] = [];
/** Each server has its own connections. */
function server() {
  const pool = new Pool({ connectionString: database.url });
  pools.push(pool);
  return pool;
}

beforeAll(async () => {
  database = await startPostgres();
}, 120_000);

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await database?.stop();
});

it("applies each migration one time when servers start together, and again later", async () => {
  await Promise.all([server(), server(), server(), server()].map((pool) => migrate(pool)));

  const pool = server();
  const state = async () => ({
    schema: await database.schema(),
    applied: (await pool.query("select name, applied_at from migration order by name")).rows,
  });
  const before = await state();
  expect(before.applied[0]).toMatchObject({ name: "0001_catalog.sql" });
  expect(before.schema.join("\n")).toContain("column public.product.title jsonb");

  await migrate(pool);
  expect(await state()).toEqual(before);
});

it("applies a file of a second package that has the same name, also after a later one", async () => {
  const pool = server();
  await migrate(pool);
  const directory = await mkdtemp(join(tmpdir(), "primrow-"));
  try {
    const second = { prefix: "second/", folder: pathToFileURL(`${directory}/`) };
    await writeFile(join(directory, "0002_later.sql"), "create table later (id text)");
    await migrate(pool, second);
    // Two branches can add files, and the one with the lower number can come last.
    await writeFile(join(directory, "0001_catalog.sql"), "create table extra (id text)");
    await migrate(pool, second);
    await migrate(pool, second);
  } finally {
    await rm(directory, { recursive: true });
  }
  expect((await database.schema()).join("\n")).toContain("column public.extra.id text");
});

/**
 * Applies the files from `first` while an older server is in the middle of a transaction. The files
 * wait for its first statement, and its second one must not wait for them.
 */
async function migrateDuring(first: string, [start, table, end]: [string, string, string]) {
  const other = await startPostgres();
  const pool = new Pool({ connectionString: other.url });
  const directory = await mkdtemp(join(tmpdir(), "primrow-"));
  const client = await pool.connect();
  try {
    const all = new URL("../migrations/", import.meta.url);
    for (const file of await readdir(all)) {
      if (file < first) await cp(new URL(file, all), join(directory, file));
    }
    await migrate(pool, { prefix: "", folder: pathToFileURL(`${directory}/`) });
    await client.query("begin");
    await client.query(start);
    const migration = migrate(pool);
    migration.catch(() => {});
    const isWaiting = async () =>
      (
        await pool.query(
          `select from pg_locks where relation = '${table}'::regclass and not granted`,
        )
      ).rowCount === 1;
    while (!(await isWaiting())) await sleep(20);
    await client.query(end);
    await client.query("commit");
    await migration;
  } finally {
    client.release(true);
    await pool.end();
    await rm(directory, { recursive: true });
    await other.stop();
  }
}

it(
  "adds the inviters while an older server deletes the keys and then the people of a store",
  () => migrateDuring("0025", ["delete from api_key", "api_key", "delete from person"]),
  30_000,
);

it(
  "changes the events while an older server saves some, which reads the number of the day first",
  () =>
    migrateDuring("0028", [
      "select from event_day",
      "event_day",
      "delete from event; delete from event_day",
    ]),
  30_000,
);
