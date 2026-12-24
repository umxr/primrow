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

type ByMarket = Record<string, string[]>;
const EUROPE = { europe: ["DE", "FR"] };
const HAT = {
  ...{ id: "1", title: { en: "Hat" }, description: { en: "" } },
  ...{ tags: [], images: [], variants: [], metafields: {} },
};

async function newStore() {
  const id = await createCatalog(pool).createStore({ defaultLocale: "en" });
  const catalog = createCatalog(pool).forStore(id);
  /** Does the first step of an import. */
  const start = (byMarket: ByMarket, fallback?: string) =>
    catalog.saveMarkets(
      Object.entries(byMarket).map(([id, countries]) => ({ id, currency: "EUR", countries })),
      fallback,
    );
  const importAll = async (byMarket: ByMarket, fallback?: string) => {
    await start(byMarket, fallback);
    await catalog.completeMarkets();
  };
  const read = async (): Promise<Record<string, string>> => {
    const { byCountry, fallback } = await createMarkets(pool).read(id);
    return { ...Object.fromEntries(byCountry), ...(fallback && { fallback }) };
  };
  return { catalog, start, importAll, read };
}

it("gives a country to its most specific market, and the others to the fallback", async () => {
  const { catalog, start, read } = await newStore();
  expect(await read()).toEqual({});
  const all = { ...EUROPE, "z germany": ["DE"], "a germany": ["DE"] };
  const expected = { DE: "a germany", FR: "europe", fallback: "europe" };
  // The first import has no complete market, so its shoppers get the products that are there.
  await start(all, "FR");
  expect(await read()).toEqual(expected);
  await catalog.completeMarkets();
  expect(await read()).toEqual(expected);
  await start(all, "US");
  expect(await read(), "no market has the fallback").toEqual({ DE: "a germany", FR: "europe" });
  await start(all);
  expect(await read()).toEqual({ DE: "a germany", FR: "europe" });
});

it("gives a country to a new market when the index has its products", async () => {
  const { catalog, start, importAll, read } = await newStore();
  await importAll(EUROPE, "DE");

  await start({ ...EUROPE, germany: ["DE"], japan: ["JP"] }, "DE");
  // Before, the shoppers in Japan had the market of the fallback.
  const before = { DE: "europe", FR: "europe", JP: "europe", fallback: "europe" };
  expect(await read()).toEqual(before);
  await catalog.saveProducts([{ ...HAT, publishedIn: ["europe", "germany"] }]);
  await catalog.completeMarkets();
  expect(await read(), "the index does not have the product").toEqual(before);
  await catalog.forgetChanges(await catalog.readChangedProducts());
  const after = { DE: "germany", FR: "europe", JP: "japan", fallback: "germany" };
  expect(await read()).toEqual(after);
  await catalog.saveProducts([{ ...HAT, publishedIn: ["europe"] }]);
  expect(await read(), "a later change of a product").toEqual(after);
});

it("keeps the old fallback until the market of the new one is complete", async () => {
  const { catalog, start, importAll, read } = await newStore();
  await importAll(EUROPE, "FR");
  await start({ ...EUROPE, america: ["US"] }, "US");
  const before = { DE: "europe", FR: "europe", US: "europe", fallback: "europe" };
  expect(await read()).toEqual(before);
  // The import failed, and the next one starts.
  await start({ ...EUROPE, america: ["US"], canada: ["CA"] }, "CA");
  expect(await read()).toEqual({ ...before, CA: "europe" });
  // The merchant also removes the old market of these shoppers.
  await start({ america: ["US"] }, "US");
  expect(await read()).toEqual({ US: "europe", fallback: "europe" });
  // A different market replaces the one that was never complete.
  await start({ canada: ["CA"], "new america": ["US"] }, "US");
  expect(await read()).toEqual({ CA: "europe", US: "europe", fallback: "europe" });
  await catalog.completeMarkets();
  expect(await read()).toMatchObject({ US: "new america", fallback: "new america" });
});

it("keeps the shoppers of a removed market only when they have no complete one", async () => {
  const { catalog, start, importAll, read } = await newStore();
  const germany = { germany: ["DE"] };
  await importAll({ ...EUROPE, ...germany, japan: ["JP"], spain: ["ES"] }, "FR");

  const next = { ...EUROPE, "new japan": ["JP"] };
  await start(next, "JP");
  // Spain is in no market now, so its shoppers get the fallback.
  expect(await read()).toEqual({ DE: "europe", FR: "europe", JP: "japan", fallback: "japan" });
  // A market that comes back can have lost some of its products in the import.
  await start({ ...next, ...germany }, "JP");
  expect((await read()).DE).toBe("europe");
  // The old market of Japan has no products now.
  await catalog.saveProducts([{ ...HAT, publishedIn: ["new japan"] }]);
  await catalog.completeMarkets();
  expect(await read()).toMatchObject({ JP: "new japan", fallback: "new japan" });
  await catalog.forgetChanges(await catalog.readChangedProducts());
  expect(await read()).toMatchObject({ DE: "germany", JP: "new japan", fallback: "new japan" });
});
