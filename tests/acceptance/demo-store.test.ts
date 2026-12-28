// UMA-351: a public demo has its own store with invented products, and no Shopify.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PRODUCTS as ROWS } from "../../apps/demo/products.ts";
import { driver } from "../../packages/core/src/acceptance-driver.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";

const SEED = fileURLToPath(new URL("../../apps/demo/seed.ts", import.meta.url));
const PRODUCTS = 300;
/** A visitor can compare this number of products. */
const CHOICE = 4;
const FILTERS = [
  "filter.type",
  "filter.vendor",
  "filter.option.Color",
  "filter.price",
  "filter.available",
];
/** A change must be in the index in this time. */
const IN_TIME = { timeout: 15_000, interval: 200 };

let database: TestDatabase;
let server: PrimrowServer;
let settings: Record<string, string>;

/** The keys that a second run gets from the file `.env`. */
const keys = () => ({
  VITE_PRIMROW_KEY: settings.VITE_PRIMROW_KEY ?? "",
  PRIMROW_SECRET_KEY: settings.PRIMROW_SECRET_KEY ?? "",
});

/** Gives the lines that the script writes for the file `.env`. */
async function seed(environment: Record<string, string> = {}) {
  const { stdout } = await promisify(execFile)(process.execPath, [SEED], {
    env: { PATH: process.env.PATH, DATABASE_URL: database.url, ...environment },
  });
  return Object.fromEntries(
    stdout
      .trim()
      .split("\n")
      .map((line) => line.split("=") as [string, string]),
  );
}

interface Results {
  total: number;
  products: {
    title: string;
    handle: string;
    available: boolean;
    image: { url: string };
    price: { min: string; currency: string };
  }[];
  filters: { filter: string; values?: { value: string }[] }[];
}
async function search(q: string, parameters: Record<string, string> = {}) {
  const all = { key: settings.VITE_PRIMROW_KEY ?? "", locale: "en", country: "GB", q };
  const query = new URLSearchParams({ ...all, limit: "100", ...parameters });
  const answer = await fetch(`${server.url}/v1/search?${query}`);
  return answer.ok ? ((await answer.json()) as Results) : undefined;
}
/** All products, because one answer has 100 at most. */
async function searchAll(parameters: Record<string, string> = {}) {
  const pages = await Promise.all(
    ["1", "2", "3"].map((page) => search("", { ...parameters, page })),
  );
  return pages.flatMap((page) => page?.products ?? []);
}
const filtersOf = (results?: Results) => results?.filters.map(({ filter }) => filter);
/** Sends a request of the merchant. */
async function send(method: string, path: string, body?: object) {
  const answer = await fetch(`${server.url}/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${settings.PRIMROW_SECRET_KEY}`,
      "content-type": "application/json",
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  expect(answer.status, path).toBe(200);
  return (await answer.json()) as { version: number };
}
const titlesOf = async (q: string) => (await search(q))?.products.map(({ title }) => title);

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  // The script can be the first program that uses the database.
  settings = await seed();
  server = await createPrimrowServer(database.url, "http://127.0.0.1:1", engine.url);
  await server.start();
  const isReady = async () => expect((await search(""))?.total).toBe(PRODUCTS);
  await vi.waitFor(isReady, { timeout: 60_000, interval: 200 });
}, 120_000);
afterAll(async () => {
  await server?.crash();
  await database?.stop();
});

it("writes the settings of the demo", () => {
  expect(settings).toEqual({
    DEMO_STORE_ID: expect.stringMatching(/^[\da-f-]{36}$/),
    VITE_PRIMROW_KEY: expect.stringMatching(/^pk_/),
    PRIMROW_SECRET_KEY: expect.stringMatching(/^sk_/),
  });
});

it("has products with a price and a picture, for shoppers from all countries", async () => {
  for (const country of ["GB", "US", "JP"]) {
    const products = await searchAll({ country });
    expect(new Set(products.map(({ handle }) => handle)).size).toBe(PRODUCTS);
    for (const { title, handle, image, price } of products) {
      expect(handle, title).toMatch(/^[a-z\d]+(-[a-z\d]+)*$/);
      expect(image.url).toBe(`/pictures/${handle}.svg`);
      expect(Number(price.min), title).toBeGreaterThan(1);
      expect(price.currency).toBe("GBP");
    }
    expect(new Set(products.map(({ available }) => available))).toEqual(new Set([true, false]));
  }
});

it("has filters, synonyms and typing errors to try", async () => {
  expect(filtersOf(await search("", { count: "store" }))).toEqual(FILTERS);
  const sofas = await titlesOf("couch");
  expect(sofas).toEqual(expect.arrayContaining(["Corner Sofa Bed", "Velvet Sofa 3 Seater"]));
  expect(await titlesOf("snowbord")).toContain("All Mountain Snowboard");
});

// UMA-372: a list with one product shows no order, no filter and no rule.
it("gives a choice of products for each type and for usual searches", async () => {
  const types = Map.groupBy(ROWS, ([, type]) => type);
  const small = [...types].filter(([, rows]) => rows.length < CHOICE);
  expect(small.map(([type, rows]) => `${type}: ${rows.length}`)).toEqual([]);

  const typeOf = new Map(ROWS.map(([title, type]) => [title, type]));
  for (const [q, type] of Object.entries({
    ...{ watch: "Watches", belt: "Belts", sunglasses: "Sunglasses", candle: "Candles" },
    ...{ "yoga mat": "Yoga", "coffee table": "Tables", couch: "Sofas", sneakers: "Shoes" },
    ...{ jeans: "Jeans", skirt: "Skirts", hoodie: "Hoodies", tent: "Tents", kettle: "Kettles" },
    ...{ necklace: "Jewellery", lipstick: "Makeup", backpack: "Bags", suitcase: "Luggage" },
    ...{ "desk chair": "Chairs", shampoo: "Haircare", "water bottle": "Bottles", tea: "Tea" },
  })) {
    const first = (await titlesOf(q))?.slice(0, 3).map((title) => typeOf.get(title));
    expect(first, q).toEqual([type, type, type]);
  }
});

it("gives a choice of products also after a filter for the color", async () => {
  for (const [q, color] of [
    ["dress", "Black"],
    ["shirt", "Blue"],
    ["jacket", "Black"],
    ["bag", "Black"],
    ["watch", "Silver"],
    ["sofa", "Grey"],
  ] as const) {
    expect((await search(q, { "filter.option.Color": color }))?.total, q).toBeGreaterThan(2);
  }
});

it("brings the same store back to the first state when it runs again", async () => {
  const id = settings.DEMO_STORE_ID ?? "";
  const catalog = await driver.open(database.url);
  for (const product of ["linen-shirt", "added"]) {
    await catalog.saveProduct(id, {
      id: product,
      title: { en: `Zebra ${product}` },
      description: { en: "" },
      publishedIn: ["primrow-demo"],
      metafields: {},
      variants: [
        {
          id: "1",
          options: [],
          prices: [{ market: "primrow-demo", amount: 1, currency: "GBP" }],
        },
      ],
    });
  }
  await expect.poll(() => titlesOf("zebra"), IN_TIME).toHaveLength(2);
  await send("PUT", "filters", { filters: [{ name: "vendor" }] });
  const { version } = await send("PUT", "rules/draft", {
    rules: [{ queries: ["snowboard"], hide: [{ products: ["all-mountain-snowboard"] }] }],
  });
  await send("POST", "rules/publish", { version });
  await expect.poll(() => titlesOf("snowboard"), IN_TIME).not.toContain("All Mountain Snowboard");

  // The keys operate, so the script makes no new ones.
  expect(await seed({ DEMO_STORE_ID: id, ...keys() })).toEqual({ DEMO_STORE_ID: id });
  await expect.poll(() => titlesOf("zebra"), IN_TIME).toEqual([]);
  expect((await search(""))?.total).toBe(PRODUCTS);
  expect(await titlesOf("linen shirt")).toContain("Linen Shirt");
  await expect.poll(() => titlesOf("snowboard"), IN_TIME).toContain("All Mountain Snowboard");
  expect(filtersOf(await search("", { count: "store" }))).toEqual(FILTERS);
  expect(await titlesOf("couch")).toContain("Corner Sofa Bed");
  expect(await catalog.listProductIds(id)).toHaveLength(PRODUCTS);
  expect(await database.run("select count(*) from market where complete_at is null")).toBe("0");
  await catalog.close();
  expect(await database.run("select count(*) from store")).toBe("1");
});

it("does not make a new store for a wrong ID", async () => {
  const wrong = seed({ DEMO_STORE_ID: "6f1b4c1e-0f4e-4d0e-9d43-0c7d3c0f3a11" });
  await expect(wrong).rejects.toThrow("does not exist");
  expect(await database.run("select count(*) from store")).toBe("1");
});

it("does not change a store that it did not make", async () => {
  const catalog = await driver.open(database.url);
  const id = await catalog.createStore({ defaultLocale: "en" });
  await catalog.saveMarket(id, { id: "world", currency: "EUR" });
  await catalog.close();
  const before = await database.dump();
  await expect(seed({ DEMO_STORE_ID: id })).rejects.toThrow("is not a store of the demo");
  expect(await database.dump()).toBe(before);
});

it("gives a new key when a key is lost or belongs to a different store", async () => {
  const id = settings.DEMO_STORE_ID ?? "";
  const { VITE_PRIMROW_KEY, PRIMROW_SECRET_KEY } = keys();
  // A stop after the first key loses the second one.
  const lost = await seed({ DEMO_STORE_ID: id, VITE_PRIMROW_KEY });
  expect(lost).toEqual({
    DEMO_STORE_ID: id,
    PRIMROW_SECRET_KEY: expect.stringMatching(/^sk_/),
  });
  expect(lost.PRIMROW_SECRET_KEY).not.toBe(PRIMROW_SECRET_KEY);
  const answer = await fetch(`${server.url}/v1/rules/draft`, {
    headers: { authorization: `Bearer ${lost.PRIMROW_SECRET_KEY}` },
  });
  expect(answer.status).toBe(200);

  const other = await seed();
  expect(other.DEMO_STORE_ID).not.toBe(id);
  const mixed = { VITE_PRIMROW_KEY: other.VITE_PRIMROW_KEY ?? "", PRIMROW_SECRET_KEY };
  expect(await seed({ DEMO_STORE_ID: id, ...mixed })).toEqual({
    DEMO_STORE_ID: id,
    VITE_PRIMROW_KEY: expect.stringMatching(/^pk_/),
  });
});

it("restores the store also when it cannot have more keys", async () => {
  const { DEMO_STORE_ID: id = "", ...known } = await seed();
  await database.run(
    `insert into api_key (id, store_id, type, name, hash)
     select gen_random_uuid(), '${id}', 'secret', 'Old', sha256(n::text::bytea)
     from generate_series(1, 48) n`,
  );
  await database.run(`delete from product where store_id = '${id}'`);
  // An ID in capital letters is the same ID, so the known keys operate.
  const upper = await seed({ DEMO_STORE_ID: id.toUpperCase(), ...known });
  expect(upper).toEqual({ DEMO_STORE_ID: id });

  await database.run(`delete from product where store_id = '${id}'`);
  await expect(seed({ DEMO_STORE_ID: id })).rejects.toThrow("50 keys at most");
  expect(await database.run(`select count(*) from product where store_id = '${id}'`)).toBe(
    String(PRODUCTS),
  );
});

it("lets only one run change the store at a time", async () => {
  const id = settings.DEMO_STORE_ID ?? "";
  const runs = await Promise.allSettled(
    Array.from({ length: 3 }, () => seed({ DEMO_STORE_ID: id, ...keys() })),
  );
  const refused = runs.filter((run) => run.status === "rejected");
  expect(refused.length).toBeLessThan(3);
  for (const { reason } of refused) expect(String(reason)).toContain("A different run");
  expect((await search(""))?.total).toBe(PRODUCTS);
});

it("needs the address of the database", async () => {
  // Without it, the database driver uses the default database of the computer.
  await expect(seed({ DATABASE_URL: "" })).rejects.toThrow("DATABASE_URL");
});
