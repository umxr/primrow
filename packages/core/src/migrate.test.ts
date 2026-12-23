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
  await Promise.all([server(), server(), server(), server()].map(migrate));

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
