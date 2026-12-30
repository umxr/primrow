import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { createCatalog, migrate, readPlanUses, setPlan } from "./index.ts";

let database: TestDatabase;
let pool: Pool;
beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

const PLAN = { name: "Small", maxProducts: 5, maxSearches: 10 };

it("tells that the store does not exist when its deletion ends first", async () => {
  const id = await createCatalog(pool).createStore({ defaultLocale: "en" });
  const deletion = await pool.connect();
  try {
    await deletion.query("begin");
    await deletion.query("delete from store where id = $1", [id]);
    const answer = setPlan(pool, id, PLAN);
    await vi.waitFor(async () => {
      const { rowCount } = await pool.query("select from pg_locks where not granted");
      expect(rowCount).toBe(1);
    });
    await deletion.query("commit");
    expect(await answer).toBe(false);
  } finally {
    deletion.release();
  }
  expect(await readPlanUses(pool)).toEqual(new Map());
});
