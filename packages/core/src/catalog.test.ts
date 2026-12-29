import { setTimeout as sleep } from "node:timers/promises";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  type Catalog,
  type Collection,
  createCatalog,
  migrate,
  type Product,
  type ProductState,
  type Variant,
} from "./index.ts";
import { lockInTransaction } from "./lock.ts";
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
  await store.saveMarkets([{ id: "eu", currency: "EUR" }]);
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

const list = (id: string, productIds: string[]): Collection => ({
  id,
  title: { en: id },
  productIds,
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

it("names the products and the collections in the language that each of them has", async () => {
  // A different platform can give the same IDs to two stores.
  const other = await newStore();
  await other.saveProducts([product("old", { title: { en: "Other" } })]);
  await other.saveCollections([list("c", ["old"])]);
  const store = await newStore();
  const old = product("old", { title: { en: "Hat", fr: "Chapeau" }, publishedIn: [] });
  await store.saveProducts([jacket, old]);
  await store.saveCollections([
    { ...list("c", ["old", "later"]), title: { en: "Hats", fr: "Été" } },
  ]);
  await store.changeDefaultLocale("fr");
  await store.saveProducts([{ ...old, id: "new", description: { fr: "" } }]);

  expect(await store.nameProducts(["new", "unknown", "jacket", "old"])).toEqual([
    { id: "new", title: "Chapeau", isPublished: false },
    {
      id: "jacket",
      title: "Jacket",
      image: { url: "https://example.com/1.jpg" },
      isPublished: true,
    },
    { id: "old", title: "Hat", isPublished: false },
  ]);
  const hats = { collections: [{ id: "c", title: "Hats", products: 2 }], total: 1 };
  const page = { page: 1, limit: 10 };
  expect(await store.findCollections(page)).toEqual(hats);
  expect(await store.findCollections({ ...page, text: "hAt" })).toEqual(hats);
  expect(await store.findCollections({ ...page, text: "été" })).toEqual({
    collections: [],
    total: 0,
  });
  expect(await store.findCollections({ page: 2, limit: 10 }), "after the last page").toEqual({
    collections: [],
    total: 1,
  });
});

it("gives the collections of each product, and only those of the store", async () => {
  const [store, other] = [await newStore(), await newStore()];
  const collection = (id: string, productIds: string[]) => ({ id, title: { en: id }, productIds });
  await store.saveCollections([collection("a", ["1", "2"]), collection("b", ["1"])]);
  await other.saveCollections([collection("c", ["1"])]);
  expect(await store.readCollectionsOf(["1", "2", "3"])).toEqual(
    new Map([
      ["1", new Set(["a", "b"])],
      ["2", new Set(["a"])],
    ]),
  );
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

it("keeps the default locale of an item until the next save, in one store only", async () => {
  const [store, other] = [await newStore(), await newStore()];
  for (const each of [store, other]) {
    await each.saveProducts([product("1"), product("2")]);
    await each.saveCollections([list("sale", ["1"])]);
    // The items from before the migration do not have a locale.
    for (const table of ["product", "collection"]) {
      await pool.query(`update ${table} set default_locale = null where store_id = $1`, [each.id]);
    }
  }
  const german = { title: { de: "Eins" }, description: { de: "" } };
  const readLocales = async ({ readProductsAfter }: typeof store) =>
    (await readProductsAfter("")).map(({ id, defaultLocale }) => [id, defaultLocale]);

  await store.changeDefaultLocale("de");
  await store.changeDefaultLocale("de");
  await store.saveProducts([product("1", german)]);
  await expect(store.saveProducts([product("2")])).rejects.toThrow('default locale "de"');
  expect(await readLocales(store)).toEqual([
    ["1", "de"],
    ["2", "en"],
  ]);
  const shopper = { locale: "fr", market: "eu" };
  const titles = () =>
    Promise.all(
      ["1", "2"].map(async (id) => (await store.readProductForShopper(id, shopper))?.title),
    );
  expect(await titles()).toEqual(["Eins", "2"]);
  expect(await store.readCollectionForShopper("sale", shopper)).toMatchObject({ title: "sale" });

  await store.changeDefaultLocale("fr");
  expect(await titles(), "after a second change").toEqual(["Eins", "2"]);
  await store.saveCollections([{ ...list("sale", ["1"]), title: { fr: "Soldes" } }]);
  for (const locale of ["fr", "en"]) {
    const seen = await store.readCollectionForShopper("sale", { ...shopper, locale });
    expect(seen, locale).toMatchObject({ title: "Soldes" });
  }

  expect(await other.readDefaultLocale()).toBe("en");
  expect((await readLocales(other)).map(([, locale]) => locale)).toEqual(["en", "en"]);
});

it("changes the default locale only when no save is active, because they can block each other", async () => {
  const store = await newStore();
  let isDone = false;
  let change: Promise<void> | undefined;
  await inTransaction(pool, async (client) => {
    await lockInTransaction(client, "save", store.id, "shared");
    change = store.changeDefaultLocale("de").then(() => {
      isDone = true;
    });
    await sleep(300);
    expect(isDone).toBe(false);
  });
  await change;
  expect(await store.readDefaultLocale()).toBe("de");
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
    await store.saveMarkets([{ id: "eu", currency: "EUR" }]);
    await store.saveProducts([jacket]);
    await store.saveCollections([{ id: "c", title: { en: "C" }, productIds: ["jacket"] }]);
  }
  await catalog.deleteStore(ids[0]);
  await catalog.deleteStore(ids[0]);
  expect(await catalog.listDeletedStores()).toEqual([ids[0]]);
  await catalog.forgetDeletedStore(ids[0]);
  expect(await catalog.forStore(ids[0]).readDefaultLocale()).toBeUndefined();
  expect(await catalog.forStore(ids[1]).readDefaultLocale()).toBe("en");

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
    await each.saveMarkets([{ id: "old", currency: "GBP" }]);
    await each.saveProducts([product("old"), product("new", { publishedIn: ["eu", "old"] })]);
    await each.saveCollections([collection]);
  }
  const { rows } = await pool.query("select clock_timestamp() as now");

  await inTransaction(pool, async (client) => {
    const inside = catalog.forStore(store.id, client);
    await inside.saveMarkets([{ id: "eu", currency: "EUR" }]);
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
  expect(await store.readChangedProducts(), "the index must follow").toMatchObject([
    { id: "a", product: null },
    { id: "b", collections: [{ id: "b" }] },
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
    await store.saveMarkets([{ id: "eu", currency: "EUR" }]);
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

  it("gives the changes after a revision, also of a product that changed again", async () => {
    const store = await newStore();
    await store.saveProducts([product("a"), product("b"), product("c")]);
    const [first] = await store.readChangedProducts();
    const after = first?.revision ?? 0;
    const idsAfter = async (revision: number) =>
      (await store.readChangedProducts(revision)).map(({ id }) => id).toSorted();
    expect(await idsAfter(after)).toEqual(["a", "b", "c"].filter((id) => id !== first?.id));
    await store.saveProducts([product(first?.id ?? "")]);
    expect(await idsAfter(after)).toEqual(["a", "b", "c"]);
    const last = (await store.readChangedProducts()).at(-1)?.revision ?? 0;
    expect(await idsAfter(last)).toEqual([]);
  });

  it("does not remove a product while a save of the same products is active", async () => {
    const store = await newStore();
    await store.saveProducts([product("a"), product("m"), product("z")]);
    const [before] = await store.readChangedProducts();
    const { rows } = await pool.query("select clock_timestamp() as now");
    let removal: Promise<void> | undefined;
    await inTransaction(pool, async (client) => {
      const inside = catalog.forStore(store.id, client);
      await inside.saveMarkets([{ id: "eu", currency: "EUR" }]);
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

  it.each([
    ["variants", 9000, 0],
    ["collections", 0, 9000],
  ])("gives products with very many %s in small parts", async (_, variantCount, listCount) => {
    const store = await newStore();
    const variants = Array.from({ length: variantCount }, (_, i) => variant(`v${i}`));
    const ids = ["a", "b", "c", "d"];
    await store.saveProducts(ids.map((id) => product(id, { variants })));
    await store.saveCollections(Array.from({ length: listCount }, (_, i) => list(`c${i}`, ids)));
    const parts: string[][] = [];
    for (let after = ""; after !== "d"; after = parts.at(-1)?.at(-1) ?? "d") {
      parts.push((await store.readProductsAfter(after)).map(({ id }) => id));
    }
    expect(parts).toEqual([["a", "b", "c"], ["d"]]);
  });
});

describe("the collections of the products in the search index", () => {
  /** A store whose search index has all of these products. */
  async function newIndexedStore(ids: string[]) {
    const store = await newStore();
    /** Accepts a state as the search engine does: it refuses an older revision. */
    const index = new Map<string, ProductState>();
    /** Gives the IDs of the changes in the order of the alphabet. */
    async function writeChanges() {
      const changes = await store.readChangedProducts();
      for (const state of changes) {
        if (state.revision >= (index.get(state.id)?.revision ?? 0)) index.set(state.id, state);
      }
      await store.forgetChanges(changes);
      return changes.map(({ id }) => id).toSorted();
    }
    const show = (collection: string) =>
      [...index.values()]
        .flatMap(({ id, product, collections }) => {
          const rank = collections.find(({ id }) => id === collection)?.rank;
          return product && rank !== undefined ? [{ id, rank }] : [];
        })
        .toSorted((a, b) => a.rank - b.rank)
        .map(({ id }) => id);
    await store.saveProducts(ids.map((id) => product(id)));
    await writeChanges();
    return { ...store, writeChanges, show };
  }

  it("changes only the products that come, go or move", async () => {
    const store = await newIndexedStore(["a", "b", "c", "d", "e", "other"]);
    const { writeChanges, show } = store;
    await store.saveCollections([list("1", ["a", "b", "later", "c", "d"]), list("2", ["d", "a"])]);
    expect(await writeChanges()).toEqual(["a", "b", "c", "d"]);
    expect([show("1"), show("2")]).toEqual([
      ["a", "b", "c", "d"],
      ["d", "a"],
    ]);

    await store.saveCollections([list("1", ["d", "a", "b", "later", "c"]), list("2", ["d", "a"])]);
    expect(await writeChanges(), "one move").toEqual(["d"]);
    expect(show("1")).toEqual(["d", "a", "b", "c"]);
    await store.saveCollections([list("1", ["d", "a", "later", "c", "e"])]);
    expect(await writeChanges(), "b goes and e comes").toEqual(["b", "e"]);
    await store.saveCollections([
      { ...list("1", ["d", "a", "later", "c", "e"]), title: { en: "New" } },
    ]);
    expect(await writeChanges(), "only the title").toEqual([]);

    await store.saveProducts([product("later"), product("a", { vendor: "New" })]);
    expect(await writeChanges()).toEqual(["a", "later"]);
    expect([show("1"), show("2")]).toEqual([
      ["d", "a", "later", "c", "e"],
      ["d", "a"],
    ]);
  });

  it("changes the products of a deleted collection, in one store only", async () => {
    const [store, other] = [await newIndexedStore(["a", "b"]), await newIndexedStore(["a"])];
    const all = [list("1", ["a", "gone"]), list("2", ["a", "b"]), list("3", ["b"])];
    for (const each of [store, other]) {
      await each.saveCollections(all);
      await each.writeChanges();
    }
    await store.removeCollections(["1", "unknown"]);
    expect(await store.writeChanges()).toEqual(["a"]);
    expect([store.show("1"), store.show("2")]).toEqual([[], ["a", "b"]]);

    const { rows } = await pool.query("select clock_timestamp() as now");
    await store.saveMarkets([{ id: "eu", currency: "EUR" }]);
    await store.saveProducts([product("a"), product("b")]);
    await store.saveCollections([list("2", ["a", "b"])]);
    await store.writeChanges();
    await store.removeNotSavedSince(rows[0].now);
    expect(await store.writeChanges()).toEqual(["b"]);
    expect([store.show("2"), store.show("3")]).toEqual([["a", "b"], []]);
    expect(await other.writeChanges()).toEqual([]);
  });

  it("puts a new product in a collection that the store saves at the same time", async () => {
    const store = await newIndexedStore([]);
    const client = await pool.connect();
    const other = await pool.connect();
    try {
      // The product is first, and the index reads it before the end of the other transaction.
      await Promise.all([client.query("begin"), other.query("begin")]);
      await catalog.forStore(store.id, client).saveProducts([product("1")]);
      const saving = catalog.forStore(store.id, other).saveCollections([list("c", ["1", "2"])]);
      await Promise.race([saving, sleep(200)]);
      await client.query("commit");
      await saving;
      await store.writeChanges();
      await other.query("commit");
      await store.writeChanges();
      expect(store.show("c")).toEqual(["1"]);

      // The collection is first.
      await client.query("begin");
      await catalog.forStore(store.id, client).saveCollections([list("c", ["3", "1"])]);
      const later = store.saveProducts([product("3")]);
      await Promise.race([later, sleep(200)]);
      await store.writeChanges();
      await client.query("commit");
      await later;
      await store.writeChanges();
      expect(store.show("c")).toEqual(["3", "1"]);
    } finally {
      client.release();
      other.release();
    }
  });

  it("is correct after many saves of products and collections at the same time", async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `p${i}`);
    const store = await newIndexedStore(ids.slice(0, 20));
    let isSaving = true;
    const indexing = (async () => {
      while (isSaving) await store.writeChanges();
    })();
    const orders = Array.from({ length: 30 }, (_, i) => [...ids.slice(i), ...ids.slice(0, i)]);
    await Promise.all(
      orders.flatMap((order, i) => [
        store.saveProducts(order.slice(0, 15).map((id) => product(id, { tags: [`${i}`] }))),
        store.saveCollections([list("x", order), list(`y${i % 3}`, order.slice(20))]),
        ...(i % 5 === 0 ? [store.removeCollections(["y0"])] : []),
      ]),
    );
    await store.saveProducts(ids.slice(0, 20).map((id) => product(id)));
    isSaving = false;
    await indexing;
    await store.writeChanges();
    const saved = new Set(await store.listProductIds());
    for (const id of ["x", "y0", "y1", "y2"]) {
      const { productIds = [] } = (await store.readCollectionForMerchant(id)) ?? {};
      expect(store.show(id), id).toEqual(productIds.filter((product) => saved.has(product)));
    }
  });
});

/** PostgreSQL examines an empty table while the index has all changes. Then a save fills the table. */
describe("when PostgreSQL believes that a full table is empty", () => {
  const ids = Array.from({ length: 40_000 }, (_, i) => `p${i}`);
  let store: Awaited<ReturnType<typeof newStore>>;
  let limited: Pool;

  beforeAll(async () => {
    store = await newStore();
    await store.saveProducts(ids.map((id) => product(id)));
    await store.saveCollections([list("1", ids)]);
    for (const table of ["product", "product_change", "collection_product"]) {
      await pool.query(`
        alter table ${table} set (autovacuum_enabled = off);
        create table full_${table} as select * from ${table};
        delete from ${table}`);
      await pool.query(`vacuum (truncate false, analyze) ${table}`);
      await pool.query(`insert into ${table} select * from full_${table}`);
    }
    limited = new Pool({ connectionString: database.url, statement_timeout: 1500 });
  }, 60_000);

  afterAll(() => limited?.end());

  it("forgets a change in a short time", async () => {
    const changes = await store.readChangedProducts();
    await createCatalog(limited).forStore(store.id).forgetChanges(changes);
    const [next] = await store.readChangedProducts();
    expect(next?.revision).toBeGreaterThan(changes.at(-1)?.revision ?? Number.POSITIVE_INFINITY);
  });

  it("removes a collection in a short time", async () => {
    await createCatalog(limited).forStore(store.id).removeCollections(["1"]);
    expect(await store.readCollectionForMerchant("1")).toBeUndefined();
  });
});

describe("a save that must fail", () => {
  it("refuses a market of a different store, and changes nothing", async () => {
    const [storeA, storeB] = [await newStore(), await newStore()];
    await storeA.saveMarkets([{ id: "only-a", currency: "GBP" }]);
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
