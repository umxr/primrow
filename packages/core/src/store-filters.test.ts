import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createCatalog,
  createStoreFilters,
  migrate,
  StaleVersionError,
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
  expect(await filters.read(store)).toEqual({ version: 0, filters: [] });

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
  expect(await filters.save(store, saved)).toEqual({ version: 2, filters: saved });
  await filters.save(other, [{ name: "tag" }]);
  expect(await filters.read(store)).toEqual({ version: 2, filters: saved });
  expect(await filters.read(other)).toEqual({ version: 1, filters: [{ name: "tag" }] });

  await expect(filters.save(store, [], 1)).rejects.toThrow(StaleVersionError);
  // Only one of two persons who save at the same time wins.
  const both = await Promise.allSettled([1, 2, 3, 4].map(() => filters.save(store, saved, 2)));
  expect(both.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  const third = await catalog.createStore({ defaultLocale: "en" });
  const first = await Promise.allSettled([1, 2, 3, 4].map(() => filters.save(third, saved, 0)));
  expect(first.filter(({ status }) => status === "fulfilled")).toHaveLength(1);

  await filters.save(store, []);
  expect((await filters.read(store)).filters).toEqual([]);
  await catalog.deleteStore(other);
  expect((await filters.read(other)).filters).toEqual([]);
  const missing = filters.save("00000000-0000-4000-8000-000000000000" as StoreId, saved);
  await expect(missing).rejects.toThrow(UnknownStoreError);
  const based = filters.save("00000000-0000-4000-8000-000000000000" as StoreId, saved, 0);
  await expect(based).rejects.toThrow(UnknownStoreError);
});
