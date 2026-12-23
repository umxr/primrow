// UMA-297: the platform-neutral product and collection data model.
import { existsSync } from "node:fs";
import { glob, readFile } from "node:fs/promises";
import { afterAll, expect, it } from "vitest";
import type { Catalog, CatalogDriver, Product } from "./catalog-driver.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";

const core = new URL("../../packages/core/src/", import.meta.url);

let database: TestDatabase | undefined;
let opened: Promise<{ catalog: Catalog; database: TestDatabase }> | undefined;

/** All tests share one database. Each test makes its own stores. */
function setUp() {
  opened ??= (async () => {
    const file = new URL("acceptance-driver.ts", core);
    if (!existsSync(file)) {
      throw new Error("The data model does not exist: no packages/core/src/acceptance-driver.ts");
    }
    const { driver } = (await import(file.href)) as { driver: CatalogDriver };
    database = await startPostgres();
    await driver.migrate(database.url);
    return { catalog: await driver.open(database.url), database };
  })();
  return opened;
}

afterAll(async () => {
  await (await opened?.catch(() => undefined))?.catalog.close();
  await database?.stop();
});

const PREPARE_MS = 120_000; // The first run can download the PostgreSQL image.

/** A product with one variant and no options. */
function product(
  id: string,
  title: string,
  publishedIn: string[],
  prices: Product["variants"][0]["prices"],
): Product {
  return {
    id,
    title: { en: title },
    description: { en: `About ${title}` },
    publishedIn,
    variants: [{ id: `${id}-v`, options: [], prices }],
    metafields: {},
  };
}

it("stores a new locale and a new market without a schema change", {
  timeout: PREPARE_MS,
}, async () => {
  const { catalog, database } = await setUp();
  const store = await catalog.createStore({ defaultLocale: "en" });

  // Each text has the locale in it, so that a text from the wrong locale is easy to see.
  const text = (name: string, locales: string[]) =>
    Object.fromEntries(locales.map((locale) => [locale, `${name} (${locale})`]));
  const save = async (locales: string[], markets: string[]) => {
    for (const id of markets) await catalog.saveMarket(store, { id, currency: "EUR" });
    await catalog.saveProduct(store, {
      id: "shirt",
      title: text("Shirt", locales),
      description: text("A shirt", locales),
      publishedIn: markets,
      variants: [
        {
          id: "shirt-red",
          options: [{ name: text("Colour", locales), value: text("Red", locales) }],
          prices: markets.map((market, i) => ({ market, amount: 10 + i, currency: "EUR" })),
        },
      ],
      metafields: { care: text("Wash cold", locales) },
    });
    await catalog.saveCollection(store, {
      id: "summer",
      title: text("Summer", locales),
      productIds: ["shirt"],
    });
  };

  await save(["en"], ["eu"]);
  const schemaBefore = await database.schema();

  // pt-BR and pt-PT are different languages for a shopper. A model that keeps only "pt" loses one.
  const locales = ["en", "de", "pt-BR", "pt-PT", "zh-Hant"];
  await save(locales, ["eu", "germany"]);

  for (const locale of locales) {
    const context = { locale, market: "germany" };
    expect(await catalog.readProduct(store, "shirt", context)).toEqual({
      id: "shirt",
      title: `Shirt (${locale})`,
      description: `A shirt (${locale})`,
      variants: [
        {
          id: "shirt-red",
          options: [{ name: `Colour (${locale})`, value: `Red (${locale})` }],
          price: { amount: 11, currency: "EUR" },
        },
      ],
      metafields: { care: `Wash cold (${locale})` },
    });
    expect((await catalog.readCollection(store, "summer", context))?.title).toBe(
      `Summer (${locale})`,
    );
  }
  expect(await database.schema()).toEqual(schemaBefore);
});

it("gives the price of the requested market, or no price", { timeout: PREPARE_MS }, async () => {
  const { catalog } = await setUp();
  const store = await catalog.createStore({ defaultLocale: "en" });
  // Two markets use the euro, so the currency does not identify the market.
  const markets = { eu: "EUR", germany: "EUR", uk: "GBP", kuwait: "KWD", us: "USD" };
  for (const [id, currency] of Object.entries(markets)) {
    await catalog.saveMarket(store, { id, currency });
  }
  const price = async (market: string) => {
    const seen = await catalog.readProduct(store, "mug", { locale: "en", market });
    expect(seen?.variants, `the product is published in ${market}`).toHaveLength(1);
    return seen?.variants[0]?.price;
  };

  const eu = { market: "eu", amount: 19.99, currency: "EUR" };
  const germany = { market: "germany", amount: 17.49, currency: "EUR" };
  const uk = { market: "uk", amount: 16.5, currency: "GBP" };
  const kuwait = { market: "kuwait", amount: 6.125, currency: "KWD" }; // Three decimals.
  await catalog.saveProduct(
    store,
    product("mug", "Mug", Object.keys(markets), [eu, germany, uk, kuwait]),
  );

  expect(await price("eu")).toEqual({ amount: 19.99, currency: "EUR" });
  expect(await price("germany")).toEqual({ amount: 17.49, currency: "EUR" });
  expect(await price("uk")).toEqual({ amount: 16.5, currency: "GBP" });
  expect(await price("kuwait")).toEqual({ amount: 6.125, currency: "KWD" });
  expect(await price("us"), "no US price exists").toBeUndefined();

  // The next sync has a new German price and no UK price.
  const sale = { ...germany, amount: 12.99 };
  await catalog.saveProduct(store, product("mug", "Mug", Object.keys(markets), [eu, sale, kuwait]));

  expect(await price("germany")).toEqual({ amount: 12.99, currency: "EUR" });
  expect(await price("eu")).toEqual({ amount: 19.99, currency: "EUR" });
  expect(await price("uk"), "the UK price was removed").toBeUndefined();
});

it("shows a product only in the markets where it is published", {
  timeout: PREPARE_MS,
}, async () => {
  const { catalog } = await setUp();
  const store = await catalog.createStore({ defaultLocale: "en" });
  // The product has a price in each market, so a price does not tell that it is published.
  const prices = [
    { market: "uk", amount: 20, currency: "GBP" },
    { market: "eu", amount: 25, currency: "EUR" },
  ];
  for (const { market, currency } of prices) {
    await catalog.saveMarket(store, { id: market, currency });
  }
  const sync = (publishedIn: string[]) =>
    catalog.saveProduct(store, product("lamp", "Lamp", publishedIn, prices));
  await sync(["uk"]);
  await catalog.saveCollection(store, {
    id: "lights",
    title: { en: "Lights" },
    productIds: ["lamp"],
  });
  const see = async (market: string) => {
    const context = { locale: "en", market };
    return {
      title: (await catalog.readProduct(store, "lamp", context))?.title,
      inCollection: (await catalog.readCollection(store, "lights", context))?.productIds,
    };
  };
  const visible = { title: "Lamp", inCollection: ["lamp"] };
  const hidden = { title: undefined, inCollection: [] };

  expect(await see("uk")).toEqual(visible);
  expect(await see("eu")).toEqual(hidden);

  // The next sync makes the product a draft. The merchant keeps it, but no shopper sees it.
  await sync([]);
  expect(await see("uk")).toEqual(hidden);
  expect(await see("eu")).toEqual(hidden);
  expect(await catalog.listProductIds(store)).toEqual(["lamp"]);

  // Publication puts it back in the collection, although no sync of the collection occurs.
  await sync(["eu"]);
  expect(await see("uk")).toEqual(hidden);
  expect(await see("eu")).toEqual(visible);
});

it("keeps the data of each store separate when the IDs are equal", {
  timeout: PREPARE_MS,
}, async () => {
  const { catalog } = await setUp();
  const context = { locale: "en", market: "main" };
  const fill = async (name: string, amount: number, currency: string) => {
    const store = await catalog.createStore({ defaultLocale: "en" });
    await catalog.saveMarket(store, { id: "main", currency });
    await catalog.saveProduct(
      store,
      product("1", `${name} product`, ["main"], [{ market: "main", amount, currency }]),
    );
    await catalog.saveCollection(store, {
      id: "1",
      title: { en: `${name} collection` },
      productIds: ["1"],
    });
    return store;
  };
  const see = async (store: string) => ({
    product: await catalog.readProduct(store, "1", context),
    collection: await catalog.readCollection(store, "1", context),
    ids: await catalog.listProductIds(store),
  });

  const storeA = await fill("A", 10, "GBP");
  const seenByA = await see(storeA);
  expect(seenByA).toMatchObject({
    product: { title: "A product", variants: [{ price: { amount: 10, currency: "GBP" } }] },
    collection: { title: "A collection", productIds: ["1"] },
    ids: ["1"],
  });

  const storeB = await fill("B", 99, "USD");
  await catalog.saveProduct(storeB, product("2", "B only", ["main"], []));
  await catalog.saveCollection(storeB, {
    id: "2",
    title: { en: "B only" },
    productIds: ["1", "2"],
  });

  expect(await see(storeA), "store B changed what store A sees").toEqual(seenByA);
  expect(await catalog.readProduct(storeA, "2", context)).toBeUndefined();
  expect(await catalog.readCollection(storeA, "2", context)).toBeUndefined();
  expect(await see(storeB)).toMatchObject({
    product: { title: "B product", variants: [{ price: { amount: 99, currency: "USD" } }] },
    collection: { title: "B collection", productIds: ["1"] },
  });
  expect((await catalog.listProductIds(storeB)).sort()).toEqual(["1", "2"]);
});

it("stores a product that Shopify cannot have", { timeout: PREPARE_MS }, async () => {
  const { catalog } = await setUp();
  const store = await catalog.createStore({ defaultLocale: "en" });
  await catalog.saveMarket(store, { id: "Großhandel / EU", currency: "EUR" });
  const context = { locale: "en", market: "Großhandel / EU" };

  // Shopify has numeric IDs in a URL form, a maximum of three options, and a namespace in the key
  // of each metafield. This product has none of these.
  const options = ["Size", "Colour", "Frame", "Glass", "Side"].map((name) => ({
    name,
    value: `${name} 1`,
  }));
  await catalog.saveProduct(store, {
    id: "00042/ä b",
    title: { en: "Window" },
    description: { en: "" },
    publishedIn: ["Großhandel / EU"],
    variants: [
      {
        id: "7f1c8f0e-4c1b-4b0e-9d55-0a4f3f0b9a10",
        options: options.map(({ name, value }) => ({ name: { en: name }, value: { en: value } })),
        prices: [{ market: "Großhandel / EU", amount: 250, currency: "EUR" }],
      },
    ],
    metafields: { height: 120.5, fireproof: false, norm: "0042" },
  });

  expect(await catalog.readProduct(store, "00042/ä b", context)).toEqual({
    id: "00042/ä b",
    title: "Window",
    description: "",
    variants: [
      {
        id: "7f1c8f0e-4c1b-4b0e-9d55-0a4f3f0b9a10",
        options,
        price: { amount: 250, currency: "EUR" },
      },
    ],
    metafields: { height: 120.5, fireproof: false, norm: "0042" },
  });

  // Shopify adds the option "Title" with the value "Default Title" to a product without options.
  await catalog.saveProduct(store, product("plain", "Plain", ["Großhandel / EU"], []));
  expect((await catalog.readProduct(store, "plain", context))?.variants[0]?.options).toEqual([]);
});

it("has no Shopify name in the database or in the core code", { timeout: PREPARE_MS }, async () => {
  const { database } = await setUp();
  const shopifyName = /shopify|(?<![a-z])gid(?![a-z])/i;

  const schema = await database.schema();
  expect(schema.length).toBeGreaterThan(1);
  expect(schema.filter((line) => shopifyName.test(line))).toEqual([]);

  const found: string[] = [];
  for await (const file of glob("**/*.ts", { cwd: core })) {
    if (file.endsWith(".test.ts")) continue;
    const source = await readFile(new URL(file, core), "utf8");
    // Comments can explain Shopify. Names, types and values cannot depend on it.
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    if (shopifyName.test(code)) found.push(file);
  }
  expect(found).toEqual([]);
});
