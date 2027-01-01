import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createCatalog,
  createKeys,
  findStoppedStores,
  inTransaction,
  migrate,
  type StoreId,
  setPaused,
  setStopped,
} from "./index.ts";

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

it("keeps the stop by the operator and the pause of the platform separate", async () => {
  const catalog = createCatalog(pool);
  const id: StoreId = await catalog.createStore({ defaultLocale: "en" });
  const keys = createKeys(pool);
  const { key } = await keys.create(id, { type: "public", name: "Test" });
  const pause = (isPaused: boolean) =>
    inTransaction(pool, (client) => setPaused(client, id, isPaused));
  const hasProducts = async () => !(await keys.findOwner(key))?.isStopped;

  await pause(true);
  expect(await hasProducts()).toBe(false);
  // Only the stop by the operator is for the operator and in the facts of the store.
  expect(await findStoppedStores(pool)).toEqual(new Set());
  expect(await catalog.forStore(id).isStopped()).toBe(false);
  expect(await setStopped(pool, id, true)).toEqual({ isStopped: true });
  expect(await setStopped(pool, id, false)).toEqual({ isStopped: true });
  expect(await hasProducts()).toBe(false);

  await setStopped(pool, id, true);
  await pause(false);
  expect(await hasProducts()).toBe(false);
  expect(await findStoppedStores(pool)).toEqual(new Set([id]));
  expect(await setStopped(pool, id, false)).toEqual({ isStopped: false });
  expect(await hasProducts()).toBe(true);
});
