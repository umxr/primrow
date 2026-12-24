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

const newStore = async () => {
  const id = await createCatalog(pool).createStore({ defaultLocale: "en" });
  const catalog = createCatalog(pool).forStore(id);
  /** Does the first step of an import, and gives its start. */
  const start = async (byMarket: Record<string, string[]>, fallback?: string) => {
    const { rows } = await pool.query<{ now: Date }>("select clock_timestamp() as now");
    for (const market of Object.keys(byMarket)) {
      await catalog.saveMarket({ id: market, currency: "EUR" });
    }
    await catalog.saveCountries({ byMarket, fallback });
    return rows[0]?.now as Date;
  };
  const read = async (): Promise<Record<string, string>> => {
    const { byCountry, fallback } = await createMarkets(pool).read(id);
    return { ...Object.fromEntries(byCountry), ...(fallback && { fallback }) };
  };
  return { catalog, start, read };
};
const EUROPE = { europe: ["DE", "FR"] };

it("gives a country to its most specific market, and the others to the fallback", async () => {
  const { catalog, start, read } = await newStore();
  expect(await read()).toEqual({});
  const all = { ...EUROPE, "z germany": ["DE"], "a germany": ["DE"] };
  const expected = { DE: "a germany", FR: "europe", fallback: "europe" };
  // The first import has no better market, so its shoppers get the products that are there.
  const time = await start(all, "FR");
  expect(await read()).toEqual(expected);
  await catalog.removeNotSavedSince(time);
  expect(await read()).toEqual(expected);
  await start(all, "US");
  expect(await read()).toEqual({ DE: "a germany", FR: "europe" });
  expect(await (await newStore()).read()).toEqual({});
});

it("gives a country to a new market when the index has its products", async () => {
  const { catalog, start, read } = await newStore();
  await catalog.removeNotSavedSince(await start(EUROPE, "DE"));

  const time = await start({ ...EUROPE, germany: ["DE"], japan: ["JP"] }, "DE");
  // Without a complete market, a part of the products is better than none.
  const before = { DE: "europe", FR: "europe", JP: "japan", fallback: "europe" };
  expect(await read()).toEqual(before);
  await catalog.saveProducts([
    {
      id: "1",
      title: { en: "Hat" },
      description: { en: "" },
      tags: [],
      images: [],
      publishedIn: ["europe", "germany"],
      variants: [],
      metafields: {},
    },
  ]);
  await catalog.removeNotSavedSince(time);
  expect(await read(), "the index does not have the product").toEqual(before);
  await catalog.forgetChanges(await catalog.readChangedProducts());
  const after = { DE: "germany", FR: "europe", JP: "japan", fallback: "germany" };
  expect(await read()).toEqual(after);
  await catalog.saveProducts(await catalog.readProductsForMerchant(["1"]));
  expect(await read(), "a later change of a product").toEqual(after);
});

it("keeps the shoppers of a removed market only when their new one is not complete", async () => {
  const { catalog, start, read } = await newStore();
  const first = { ...EUROPE, germany: ["DE"], japan: ["JP"], spain: ["ES"] };
  await catalog.removeNotSavedSince(await start(first, "JP"));

  const time = await start({ ...EUROPE, "new japan": ["JP"] }, "JP");
  expect(await read()).toEqual({ DE: "europe", FR: "europe", JP: "japan", fallback: "japan" });
  // Its import can have removed some of its products.
  await start({ ...EUROPE, germany: ["DE"], "new japan": ["JP"] }, "JP");
  expect((await read()).DE).toBe("europe");
  await catalog.removeNotSavedSince(time);
  expect(await read()).toEqual({
    ...{ DE: "germany", FR: "europe", JP: "new japan" },
    fallback: "new japan",
  });
});
