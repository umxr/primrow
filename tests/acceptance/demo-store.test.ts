// UMA-351: a public demo has its own store with invented products, and no Shopify.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { driver } from "../../packages/core/src/acceptance-driver.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";

const SEED = fileURLToPath(new URL("../../apps/demo/seed.ts", import.meta.url));
const PRODUCTS = 110;
/** A change must be in the index in this time. */
const IN_TIME = { timeout: 15_000, interval: 200 };

let database: TestDatabase;
let server: PrimrowServer;
let settings: Record<string, string>;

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
    const { products } = (await search("", { country })) as Results;
    expect(products).toHaveLength(100);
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
  const { filters } = (await search("", { count: "store" })) as Results;
  expect(filters.map(({ filter }) => filter)).toEqual([
    "filter.type",
    "filter.vendor",
    "filter.option.Color",
    "filter.price",
    "filter.available",
  ]);
  const sofas = (await titlesOf("couch"))?.slice(0, 2);
  expect(sofas?.toSorted()).toEqual(["Corner Sofa Bed", "Velvet Sofa 3 Seater"]);
  expect(await titlesOf("snowbord")).toContain("All Mountain Snowboard");
});

it("brings the same store back to the first state when it runs again", async () => {
  const id = settings.DEMO_STORE_ID ?? "";
  const catalog = await driver.open(database.url);
  for (const product of ["linen-shirt", "added"]) {
    await catalog.saveProduct(id, {
      id: product,
      title: { en: `Zebra ${product}` },
      description: { en: "" },
      publishedIn: ["world"],
      metafields: {},
      variants: [
        { id: "1", options: [], prices: [{ market: "world", amount: 1, currency: "GBP" }] },
      ],
    });
  }
  await expect.poll(() => titlesOf("zebra"), IN_TIME).toHaveLength(2);

  // It does not show the keys again, because it cannot know the secret one.
  expect(await seed({ DEMO_STORE_ID: id })).toEqual({ DEMO_STORE_ID: id });
  await expect.poll(() => titlesOf("zebra"), IN_TIME).toEqual([]);
  expect((await search(""))?.total).toBe(PRODUCTS);
  expect(await titlesOf("linen shirt")).toContain("Linen Shirt");
  expect(await catalog.listProductIds(id)).toHaveLength(PRODUCTS);
  await catalog.close();
  expect(await database.run("select count(*) from store")).toBe("1");
});

it("does not make a new store for a wrong ID", async () => {
  const wrong = seed({ DEMO_STORE_ID: "6f1b4c1e-0f4e-4d0e-9d43-0c7d3c0f3a11" });
  await expect(wrong).rejects.toThrow("does not exist");
  expect(await database.run("select count(*) from store")).toBe("1");
});
