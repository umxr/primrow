import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
