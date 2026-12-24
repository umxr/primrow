import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { createCatalog, createMarkets, migrate } from "./index.ts";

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

it("gives a country to the market that the last import saved", async () => {
  const [store, other] = await Promise.all(
    [1, 2].map(() => createCatalog(pool).createStore({ defaultLocale: "en" })),
  );
  if (!store || !other) throw new Error("No store");
  const catalog = createCatalog(pool).forStore(store);
  const read = async () => {
    const { byCountry, fallback } = await createMarkets(pool).read(store);
    return { ...Object.fromEntries(byCountry), fallback };
  };
  expect(await read()).toEqual({ fallback: undefined });
  await catalog.saveMarket({ id: "z", currency: "EUR", countries: ["DE", "FR"], isFallback: true });
  await catalog.saveMarket({ id: "uk", currency: "GBP", countries: ["GB"] });
  expect(await read()).toEqual({ DE: "z", FR: "z", GB: "uk", fallback: "z" });

  // The merchant removed "z", but its products stay until the end of the import.
  await catalog.saveMarket({ id: "a", currency: "EUR", countries: ["DE"], isFallback: true });
  await catalog.saveMarket({ id: "uk", currency: "GBP" });
  expect(await read()).toEqual({ DE: "a", FR: "z", fallback: "a" });
  expect((await createMarkets(pool).read(other)).byCountry.size).toBe(0);
});
