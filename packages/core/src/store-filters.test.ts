import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createCatalog,
  createStoreFilters,
  migrate,
  type StoreFilter,
  type StoreId,
  UnknownStoreError,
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

it("keeps the last filters of each store, with each text and their order", async () => {
  const catalog = createCatalog(pool);
  const filters = createStoreFilters(pool);
  const [store, other] = [
    await catalog.createStore({ defaultLocale: "en" }),
    await catalog.createStore({ defaultLocale: "en" }),
  ];
  expect(await filters.read(store)).toEqual([]);

  const saved: StoreFilter[] = [
    { name: "vendor" },
    {
      name: `option."Co\\lor"`,
      groups: [
        { value: "Blau \u0000 🧦", labels: { __proto__: "x", fr: "é" }, values: ["'", "\ud800"] },
      ],
    },
  ];
  await filters.save(store, [{ name: "price" }]);
  await filters.save(store, saved);
  await filters.save(other, [{ name: "tag" }]);
  expect(await filters.read(store)).toEqual(saved);
  expect(await filters.read(other)).toEqual([{ name: "tag" }]);

  await filters.save(store, []);
  expect(await filters.read(store)).toEqual([]);
  await catalog.deleteStore(other);
  expect(await filters.read(other)).toEqual([]);
  const missing = filters.save("00000000-0000-4000-8000-000000000000" as StoreId, saved);
  await expect(missing).rejects.toThrow(UnknownStoreError);
});
