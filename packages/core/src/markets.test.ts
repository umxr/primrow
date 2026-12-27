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
  const listIds = async () =>
    (await createMarkets(pool).list(id)).map(({ id, countries }) => [id, countries]);
  return { catalog, start, importAll, read, listIds };
}

it("lists the markets of the platform, and the one that the other shoppers have first", async () => {
  const { catalog, start, importAll, listIds } = await newStore();
  expect(await listIds()).toEqual([]);
  await importAll({ ...EUROPE, "a germany": ["DE"], old: ["US"] }, "US");
  const [europe, germany] = [
    ["europe", ["DE", "FR"]],
    ["a germany", ["DE"]],
  ];
  expect(await listIds()).toEqual([["old", ["US"]], germany, europe]);

  // Without the import, no product is in the new market.
  await catalog.saveProducts([{ ...HAT, publishedIn: ["old"] }]);
  await start({ ...EUROPE, "a germany": ["DE"], us: ["US"] }, "US");
  expect(await listIds()).toEqual([["old", []], germany, europe, ["us", ["US"]]]);
  await start({ "a germany": ["DE"] }, "DE");
  await catalog.completeMarkets();
  await catalog.forgetChanges(await catalog.readChangedProducts());
  expect(await listIds()).toEqual([germany]);
});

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
  await catalog.saveProducts([{ ...HAT, publishedIn: ["europe", "germany"] }]);
  expect(await read(), "the index does not have the first save").toEqual(before);
  await catalog.forgetChanges(await catalog.readChangedProducts());
  const after = { DE: "germany", FR: "europe", JP: "japan", fallback: "germany" };
  expect(await read()).toEqual(after);
  await catalog.saveProducts([{ ...HAT, publishedIn: ["europe"] }]);
  expect(await read(), "a later change of a product").toEqual(after);
});

it("keeps the old market while the index waits with a change from before both markets", async () => {
  const { catalog, start, read } = await newStore();
  await start(EUROPE);
  await catalog.saveProducts([{ ...HAT, publishedIn: ["europe"] }]);
  await catalog.completeMarkets();
  // The index does not accept this product, and the merchant adds a market.
  const next = { ...EUROPE, germany: ["DE"] };
  await start(next);
  await catalog.saveProducts([{ ...HAT, publishedIn: ["europe", "germany"] }]);
  await catalog.completeMarkets();
  expect(await read()).toEqual({ DE: "europe", FR: "europe" });
  // The import moves the products out of a removed market, so the new one is better.
  await start({ germany: ["DE"] });
  expect(await read()).toMatchObject({ DE: "germany" });
  await catalog.forgetChanges(await catalog.readChangedProducts());
  expect(await read()).toMatchObject({ DE: "germany" });
});

it("knows the changes that waited before the update of the database", async () => {
  const { catalog, start, importAll, read } = await newStore();
  await importAll(EUROPE);
  await start({ ...EUROPE, germany: ["DE"] });
  const product = { ...HAT, publishedIn: ["europe", "germany"] };
  await catalog.saveProducts([product]);
  await pool.query("update product_change set waiting_since = null");
  await catalog.completeMarkets();
  await catalog.saveProducts([product]);
  expect(await read()).toEqual({ DE: "europe", FR: "europe" });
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
  expect(await read()).toEqual({ ...before, CA: "europe" });
  // A different market replaces the one that was never complete.
  await start({ canada: ["CA"], "new america": ["US"] }, "US");
  expect(await read()).toEqual({ ...before, CA: "europe" });
  await catalog.completeMarkets();
  expect(await read()).toMatchObject({ US: "new america", fallback: "new america" });
});

it("keeps the shoppers of a removed market only when they have no complete one", async () => {
  const { catalog, start, importAll, read } = await newStore();
  const germany = { germany: ["DE"] };
  await importAll({ ...EUROPE, ...germany, japan: ["JP"], spain: ["ES"] }, "FR");
  await start({ ...EUROPE, "new germany": ["DE"] }, "FR");
  // The import moves the products of the old Germany to the new one, and Europe keeps its products.
  expect(await read()).toMatchObject({ DE: "europe", JP: "europe" });
  await importAll({ ...EUROPE, ...germany, japan: ["JP"], spain: ["ES"] }, "FR");

  const next = { ...EUROPE, "new japan": ["JP"] };
  await start(next, "JP");
  // Spain is in no market now, and the market of the new fallback is not complete.
  const others = { ES: "spain", FR: "europe", fallback: "europe" };
  expect(await read()).toEqual({ DE: "europe", JP: "japan", ...others });
  // A market that comes back can have lost some of its products in the import.
  await start({ ...next, ...germany }, "JP");
  expect((await read()).DE).toBe("europe");
  // The old market of Japan has no products now.
  await catalog.saveProducts([{ ...HAT, publishedIn: ["new japan"] }]);
  await catalog.completeMarkets();
  expect(await read()).toMatchObject({ JP: "new japan", fallback: "europe" });
  await catalog.forgetChanges(await catalog.readChangedProducts());
  expect(await read()).toMatchObject({ DE: "germany", JP: "new japan", fallback: "new japan" });
});

/** Gives the same numbers in each run. */
function createRandom(seed: number) {
  let state = seed;
  return (max: number) => {
    state = (state * 48271) % 2147483647;
    return state % max;
  };
}

it("never gives an empty market to shoppers who had a full one", { timeout: 60_000 }, async () => {
  const COUNTRIES = ["DE", "FR", "GB", "US"];
  const testStore = async (seed: number) => {
    const random = createRandom(seed);
    const { start, importAll, read } = await newStore();
    const newPlan = (): [ByMarket, string] => {
      const ids = ["a", "b", "c", "d"].filter(() => random(3) > 0);
      const markets = ids.map((id) => [id, COUNTRIES.filter(() => random(2) > 0)]);
      return [Object.fromEntries(markets), COUNTRIES[random(4)] ?? ""];
    };
    const steps: string[] = [];
    /** The markets that had all products, and that each list has since then. */
    let full = new Set<string>();
    let before: Record<string, string> = {};
    for (let step = 0; step < 6; step++) {
      const [markets, fallback] = newPlan();
      const isDone = step === 0 || random(3) === 0;
      steps.push(JSON.stringify([markets, fallback, isDone]));
      await (isDone ? importAll : start)(markets, fallback);
      const now = await read();
      const message = `seed ${seed}: ${steps.join(" ")} gives ${JSON.stringify(now)}`;

      const list = Object.keys(markets);
      full = new Set(isDone ? list : list.filter((id) => full.has(id)));
      const marketOf = (code: string, all: Record<string, string>) => all[code] ?? all.fallback;
      for (const code of [...COUNTRIES, "other"]) {
        const [old, own] = [marketOf(code, before), marketOf(code, now)];
        const [planned] = list
          .filter((id) => markets[id]?.includes(code))
          .sort(
            (a, b) => (markets[a]?.length ?? 0) - (markets[b]?.length ?? 0) || (a < b ? -1 : 1),
          );
        // Without a market for the country and the fallback, the store has none.
        if (planned === undefined && !list.some((id) => markets[id]?.includes(fallback))) {
          expect(own, message).toBeUndefined();
        } else if (planned !== undefined && full.has(planned)) {
          expect(own, message).toBe(planned);
        } else if (old !== undefined && full.has(old)) {
          expect(full.has(own ?? ""), message).toBe(true);
        } else if (old !== undefined) {
          // Its products can be there, because the import possibly moved none.
          expect(own === old || full.has(own ?? ""), message).toBe(true);
        } else {
          expect(own, message).toBeDefined();
        }
      }
      before = now;
    }
  };
  for (let seed = 1; seed <= 300; seed += 10) {
    await Promise.all(Array.from({ length: 10 }, (_, index) => testStore(seed + index)));
  }
});
