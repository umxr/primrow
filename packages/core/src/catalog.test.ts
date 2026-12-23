import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { type Catalog, createCatalog, migrate, type Product, type Variant } from "./index.ts";
import { inTransaction } from "./transaction.ts";

let database: TestDatabase;
let pool: Pool;
let catalog: Catalog;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  catalog = createCatalog(pool);
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

/** A store with the default locale "en" and the market "eu". */
async function newStore() {
  const id = await catalog.createStore({ defaultLocale: "en" });
  const store = catalog.forStore(id);
  await store.saveMarket({ id: "eu", currency: "EUR" });
  return { ...store, id };
}

const product = (id: string, changes: Partial<Product> = {}): Product => ({
  id,
  title: { en: id },
  description: { en: "" },
  tags: [],
  images: [],
  publishedIn: ["eu"],
  variants: [],
  metafields: {},
  ...changes,
});

const variant = (id: string, amount = "1"): Variant => ({
  id,
  available: true,
  options: [],
  prices: { eu: { amount, currency: "EUR" } },
});

const jacket: Product = {
  id: "jacket",
  handle: { en: "jacket", de: "jacke" },
  title: { en: "Jacket", de: "Jacke" },
  description: { en: "Warm", fr: "Chaud" },
  vendor: "Example",
  productType: { en: "Coats", de: "Mäntel" },
  tags: ["winter", "a, b"],
  images: [{ url: "https://example.com/1.jpg", alt: { en: "Front" } }, { url: "/2.jpg" }],
  publishedIn: ["eu"],
  variants: [
    {
      id: "blue",
      sku: "J-1",
      available: false,
      options: [{ name: { en: "Colour", de: "Farbe" }, value: { en: "Blue", fr: "Bleu" } }],
      prices: { eu: { amount: "19.90", currency: "EUR", compareAt: "25.00" } },
    },
  ],
  metafields: {
    care: { type: "localizedText", value: { en: "Wash cold", de: "Kalt waschen" } },
    uses: { type: "localizedText", value: { en: ["hike", "ski"], fr: ["ski"] } },
    sizes: { type: "number", value: [1.5, 2] },
    codes: { type: "string", value: ["01", "02"] },
  },
};

it("gives the merchant the same product and collection that was saved", async () => {
  const store = await newStore();
  const draft = product("draft", { publishedIn: [], variants: [variant("v")] });
  await store.saveProducts([jacket, draft]);
  const collection = { id: "c", title: { en: "C" }, productIds: ["later", "draft", "jacket"] };
  await store.saveCollections([collection]);

  expect(await store.readProductsForMerchant(["draft", "unknown", "jacket"])).toEqual([
    draft,
    jacket,
  ]);
  expect(await store.readCollectionForMerchant("c")).toEqual(collection);
});

it("gives the default locale for a missing translation, and never a third locale", async () => {
  const store = await newStore();
  await store.saveProducts([jacket]);
  const collection = { id: "c", title: { en: "Coats", fr: "Manteaux" }, productIds: [] };
  await store.saveCollections([collection]);
  const see = (locale: string) =>
    Promise.all([
      store.readProductForShopper("jacket", { locale, market: "eu" }),
      store.readCollectionForShopper("c", { locale, market: "eu" }),
    ]);

  const [germanProduct, germanCollection] = await see("de");
  expect(germanProduct).toEqual({
    id: "jacket",
    handle: "jacke",
    title: "Jacke",
    description: "Warm",
    vendor: "Example",
    productType: "Mäntel",
    tags: ["winter", "a, b"],
    images: [{ url: "https://example.com/1.jpg", alt: "Front" }, { url: "/2.jpg" }],
    variants: [
      {
        id: "blue",
        sku: "J-1",
        available: false,
        options: [{ name: "Farbe", value: "Blue" }],
        price: { amount: "19.90", currency: "EUR", compareAt: "25.00" },
      },
    ],
    metafields: {
      care: "Kalt waschen",
      uses: ["hike", "ski"],
      sizes: [1.5, 2],
      codes: ["01", "02"],
    },
  });
  expect(germanCollection?.title).toBe("Coats");

  // Each JavaScript object has an inherited "constructor". It is not a translation.
  for (const locale of ["de-AT", "constructor"]) {
    const [seen] = await see(locale);
    expect(seen).toMatchObject({ title: "Jacket", metafields: { care: "Wash cold" } });
  }
});

it("keeps the order of variants and collection items when a save changes it", async () => {
  const store = await newStore();
  const variants = ["c", "a", "b"].map((id) => variant(id));
  await store.saveProducts([product("1", { variants }), product("2"), product("10")]);
  const save = (productIds: string[]) =>
    store.saveCollections([{ id: "all", title: { en: "All" }, productIds }]);
  await save(["10", "1", "2"]);
  const context = { locale: "en", market: "eu" };
  const variantIds = async () =>
    (await store.readProductForShopper("1", context))?.variants.map(({ id }) => id);
  const items = async () => (await store.readCollectionForShopper("all", context))?.productIds;

  expect(await variantIds()).toEqual(["c", "a", "b"]);
  expect(await items()).toEqual(["10", "1", "2"]);

  await store.saveProducts([product("1", { variants: variants.toReversed() })]);
  await save(["2", "10", "1"]);
  expect(await variantIds()).toEqual(["b", "a", "c"]);
  expect(await items()).toEqual(["2", "10", "1"]);
});

it("deletes one store with all its data, and no other store", async () => {
  const ids = [
    await catalog.createStore({ defaultLocale: "en" }),
    await catalog.createStore({ defaultLocale: "en" }),
  ] as const;
  for (const id of ids) {
    const store = catalog.forStore(id);
    await store.saveMarket({ id: "eu", currency: "EUR" });
    await store.saveProducts([jacket]);
    await store.saveCollections([{ id: "c", title: { en: "C" }, productIds: ["jacket"] }]);
  }
  await catalog.deleteStore(ids[0]);
  await catalog.deleteStore(ids[0]);
  expect(await catalog.listDeletedStores()).toEqual([ids[0]]);
  await catalog.forgetDeletedStore(ids[0]);

  expect(await database.dump()).not.toContain(ids[0]);
  expect(await catalog.forStore(ids[1]).readProductsForMerchant(["jacket"])).toEqual([jacket]);
});

it("does not mix two saves of the same products at the same time", async () => {
  const store = await newStore();
  const ids = Array.from({ length: 20 }, (_, i) => `p${i}`);
  // Each version has different variants, prices and tags, so that a mix of two versions is visible.
  const versions = ["1", "2", "3"].map((amount) => {
    const variants = Array.from({ length: Number(amount) }, (_, i) => variant(`v${i}`, amount));
    return ids.map((id) => product(id, { tags: [amount], variants }));
  });
  const read = () => store.readProductsForMerchant(ids);

  for (let round = 0; round < 10; round++) {
    const saves = versions.flatMap((version) => [
      store.saveProducts(version),
      store.saveProducts(version.toReversed()),
    ]);
    const reads = await Promise.all([read(), read(), Promise.all(saves).then(read)]);
    for (const seen of reads.flat()) {
      const version = versions[Number(seen.tags[0]) - 1];
      expect(seen).toEqual(version?.find(({ id }) => id === seen.id));
    }
  }
});

it("removes each item without a save since a time, in one store only", async () => {
  const [store, other] = [await newStore(), await newStore()];
  const collection = { id: "c", title: { en: "C" }, productIds: ["old", "new"] };
  for (const each of [store, other]) {
    await each.saveMarket({ id: "old", currency: "GBP" });
    await each.saveProducts([product("old"), product("new", { publishedIn: ["eu", "old"] })]);
    await each.saveCollections([collection]);
  }
  const { rows } = await pool.query("select clock_timestamp() as now");

  await inTransaction(pool, async (client) => {
    const inside = catalog.forStore(store.id, client);
    await inside.saveMarket({ id: "eu", currency: "EUR" });
    await inside.saveProducts([product("new", { publishedIn: ["eu", "old"] })]);
    await inside.removeNotSavedSince(rows[0].now);
    expect(await inside.listProductIds()).toEqual(["new"]);
    expect(await store.listProductIds(), "before the commit").toEqual(["new", "old"]);
  });

  expect(await store.listProductIds()).toEqual(["new"]);
  expect(await store.readProductsForMerchant(["new"])).toMatchObject([{ publishedIn: ["eu"] }]);
  expect(await store.readCollectionForMerchant("c")).toBeUndefined();
  expect(await other.listProductIds()).toEqual(["new", "old"]);
  expect(await other.readCollectionForMerchant("c")).toEqual(collection);
});

it("removes products and collections by ID, in one store only", async () => {
  const [store, other] = [await newStore(), await newStore()];
  for (const each of [store, other]) {
    await each.saveProducts([product("a"), product("b")]);
    await each.saveCollections(
      ["a", "b"].map((id) => ({ id, title: { en: id }, productIds: ["a", "b"] })),
    );
    await each.forgetChanges(await each.readChangedProducts());
  }
  await store.removeProducts(["a", "unknown"]);
  await store.removeCollections(["a", "unknown"]);

  expect(await store.listProductIds()).toEqual(["b"]);
  expect(await store.readCollectionForMerchant("a")).toBeUndefined();
  expect(await store.readCollectionForMerchant("b")).toBeDefined();
  expect(await store.readChangedProducts(), "the index must remove it too").toMatchObject([
    { id: "a", product: null },
  ]);
  expect(await other.listProductIds()).toEqual(["a", "b"]);
  expect(await other.readCollectionForMerchant("a")).toBeDefined();
  expect(await other.readChangedProducts()).toEqual([]);
});

describe("the changes for the search index", () => {
  it("has the last state of each product that changed, until the index has it", async () => {
    const [store, other] = [await newStore(), await newStore()];
    await store.saveProducts([product("a"), product("b")]);
    await store.saveProducts([product("b", { vendor: "New" })]);
    const { rows } = await pool.query("select clock_timestamp() as now");
    await store.saveMarket({ id: "eu", currency: "EUR" });
    await store.saveProducts([product("c")]);
    await store.removeNotSavedSince(rows[0].now);
    await other.saveProducts([product("a")]);
    // The stores of the other tests changed before these two.
    expect((await catalog.listChangedStores()).slice(-2)).toEqual([store.id, other.id]);

    const changes = await store.readChangedProducts();
    const revisions = changes.map(({ revision }) => revision);
    expect(revisions).toEqual(revisions.toSorted((x, y) => x - y));
    const expected = { id: "c", defaultLocale: "en", product: product("c") };
    expect(changes).toMatchObject([
      expected,
      { id: "a", product: null },
      { id: "b", product: null },
    ]);
    expect(await store.readProductsAfter("")).toMatchObject([expected]);
    expect(await store.readProductsAfter("c")).toEqual([]);

    await store.saveProducts([product("a")]);
    await store.forgetChanges(changes);
    expect(await store.readChangedProducts()).toMatchObject([{ id: "a", product: { id: "a" } }]);
    await store.forgetChanges(await store.readChangedProducts());
    expect(await catalog.listChangedStores()).not.toContain(store.id);
  });

  it("does not remove a product while a save of the same products is active", async () => {
    const store = await newStore();
    await store.saveProducts([product("a"), product("m"), product("z")]);
    const [before] = await store.readChangedProducts();
    const { rows } = await pool.query("select clock_timestamp() as now");
    let removal: Promise<void> | undefined;
    await inTransaction(pool, async (client) => {
      const inside = catalog.forStore(store.id, client);
      await inside.saveMarket({ id: "eu", currency: "EUR" });
      await inside.saveProducts([product("m")]);
      removal = store.removeNotSavedSince(rows[0].now);
      await vi.waitUntil(async () => {
        const waiting = "select from pg_stat_activity where wait_event_type = 'Lock'";
        return (await pool.query(waiting)).rowCount;
      });
      await inside.saveProducts([product("a"), product("z")]);
    });
    await removal;
    expect(await store.listProductIds()).toEqual(["a", "m", "z"]);
    for (const { revision } of await store.readChangedProducts()) {
      expect(revision).toBeGreaterThan(before?.revision ?? 0);
    }
  });

  it("does the removal of a product after a save that is active, as its revision says", async () => {
    const store = await newStore();
    await store.saveProducts([product("slow")]);
    // The save already has its revision when the trigger makes it slow.
    await pool.query(`
      create function wait() returns trigger language plpgsql as
        $$ begin perform pg_sleep(0.3); return new; end $$;
      create trigger slow before insert on product for each row
        when (new.id = 'slow') execute function wait()`);
    const save = store.saveProducts([product("slow")]);
    await vi.waitUntil(async () => {
      const sleeping = "select from pg_stat_activity where wait_event = 'PgSleep'";
      return (await pool.query(sleeping)).rowCount;
    });
    await Promise.all([store.removeProducts(["slow"]), save]);
    await pool.query("drop function wait cascade");
    expect(await store.listProductIds()).toEqual([]);
    expect(await store.readChangedProducts()).toMatchObject([{ id: "slow", product: null }]);
  });

  it("does not wait for a save that is active, and keeps its change", async () => {
    const store = await newStore();
    await store.saveProducts([product("a"), product("b")]);
    const changes = await store.readChangedProducts();
    await inTransaction(pool, async (client) => {
      await catalog.forStore(store.id, client).saveProducts([product("a")]);
      await store.forgetChanges(changes);
    });
    expect(await store.readChangedProducts()).toMatchObject([{ id: "a" }]);
  });

  it("gives very large products in small parts", async () => {
    const store = await newStore();
    const variants = Array.from({ length: 9000 }, (_, i) => variant(`v${i}`));
    const ids = ["a", "b", "c", "d"];
    await store.saveProducts(ids.map((id) => product(id, { variants })));
    const parts: string[][] = [];
    for (let after = ""; after !== "d"; after = parts.at(-1)?.at(-1) ?? "d") {
      parts.push((await store.readProductsAfter(after)).map(({ id }) => id));
    }
    expect(parts).toEqual([["a", "b", "c"], ["d"]]);
  });
});

describe("a save that must fail", () => {
  it("refuses a market of a different store, and changes nothing", async () => {
    const [storeA, storeB] = [await newStore(), await newStore()];
    await storeA.saveMarket({ id: "only-a", currency: "GBP" });
    const before = product("1", { variants: [variant("v")] });
    await storeB.saveProducts([before]);

    const price = { amount: "1", currency: "GBP" };
    const priced = { ...variant("v"), prices: { "only-a": price } };
    for (const wrong of [{ publishedIn: ["only-a"] }, { variants: [priced] }]) {
      const save = storeB.saveProducts([product("2"), product("1", wrong)]);
      await expect(save).rejects.toThrow("foreign key");
    }
    expect(await storeB.readProductsForMerchant(["1", "2"])).toEqual([before]);
  });

  it.each([
    ["a text without the default locale", { title: { de: "Jacke" } }],
    ["a number that JSON cannot store", { metafields: { n: { type: "number", value: NaN } } }],
    ["a price that is not a number", { variants: [variant("v", "NaN")] }],
  ] satisfies [string, Partial<Product>][])("refuses %s", async (_, wrong) => {
    const store = await newStore();
    await expect(store.saveProducts([product("1", wrong)])).rejects.toThrow();
    expect(await store.listProductIds()).toEqual([]);
  });

  it("rejects when the database closes the connection, and does not stop the process", async () => {
    const save = inTransaction(pool, async (client) => {
      const { rows } = await client.query("select pg_backend_pid() as pid");
      await pool.query("select pg_terminate_backend($1)", [rows[0].pid]);
      await client.query("select pg_sleep(10)");
    });
    await expect(save).rejects.toThrow();
    expect((await pool.query("select 1 as one")).rows).toEqual([{ one: 1 }]);
  });
});
