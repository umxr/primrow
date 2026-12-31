// UMA-305: a developer adds the search to a storefront with some lines of code.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { createPrimrow, PrimrowError } from "../../packages/sdk/src/index.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";

const PACKAGE = new URL("../../packages/sdk/", import.meta.url);
const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["FR"], currency: "EUR", rate: 2 },
  ],
  definitions: [],
  products: [
    ["Linen shirt", "Red", 10],
    ["Linen shirt & tie", "Blue", 30],
    ["Wool scarf", "Red", 20],
  ].map(([title, value, price], index) => ({
    id: index + 1,
    title: String(title),
    option: { name: "Color" },
    variants: [{ value: String(value), price: Number(price) }],
  })),
  collections: [{ id: 1, title: "All", productIds: [3, 1, 2] }],
};

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;
let folder: string;
/** The package as a developer gets it, and not its source. */
let sdk: { createPrimrow: typeof createPrimrow; PrimrowError: typeof PrimrowError };
let code: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "primrow-sdk-"));
  execFileSync("bun", ["run", "build", "--outDir", folder], { cwd: PACKAGE });
  code = await readFile(join(folder, "index.js"), "utf8");
  sdk = await import(pathToFileURL(join(folder, "index.js")).href);

  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "sdk.myshopify.com", STORE);
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), folder && rm(folder, { recursive: true })]);
});
it("has an index of the store", { timeout: 60_000 }, async () => {
  // The places in the collections come into the index after the products.
  const collection = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;
  const totals = () =>
    Promise.all(
      ["search", collection].map(
        async (path) => ((await (await shop.search(path)).json()) as Results).total,
      ),
    );
  await expect.poll(totals, { timeout: 30_000 }).toEqual([3, 3]);
});

const connect = (more: Partial<Parameters<typeof createPrimrow>[0]> = {}) =>
  sdk.createPrimrow({ url: server.url, key: shop.publicKey, country: "GB", locale: "en", ...more });
const numbersOf = ({ products }: { products: { id: string }[] }) =>
  products.map(({ id }) => Number(id.split("/").pop()));

it("needs less than 10 lines for the example of its page", async () => {
  const readme = await readFile(new URL("README.md", PACKAGE), "utf8");
  const [, example = ""] = /```ts\n(.*?)```/s.exec(readme) ?? [];
  const lines = example.trim().split("\n");
  expect(lines.length).toBeGreaterThan(3);
  expect(lines.length).toBeLessThan(10);

  const own = example
    .replace(/import .* from "@primrow\/sdk";/, "")
    .replace(/url: "[^"]*"/, `url: "${server.url}"`)
    .replace(/key: "[^"]*"/, `key: "${shop.publicKey}"`);
  expect(own).not.toBe(example);
  const printed: unknown[][] = [];
  const run = new Function("createPrimrow", "console", `return (async () => {${own}})()`);
  await run(sdk.createPrimrow, { log: (...values: unknown[]) => printed.push(values) });
  expect(printed.flat().join(" ")).toContain("Linen shirt");
});

it("gives the same answers as the API", async () => {
  const primrow = connect();
  const market = gid("Market", 1);
  const filters = { "filter.option.Color": ["Red", "Blue"], "filter.price.max": 25 };
  const inAddress = { ...filters, "filter.price.max": "25" };
  expect(await primrow.search({ q: "linen", filters, count: ["option.Color", "price"] })).toEqual(
    await shop.get("search", {
      q: "linen",
      market,
      ...inAddress,
      count: ["option.Color", "price"],
    }),
  );
  expect(numbersOf(await primrow.search({ q: "linen", sort: "price_desc", limit: 1 }))).toEqual([
    2,
  ]);
  expect(numbersOf(await primrow.search({ q: "shirt & tie" }))).toEqual([2]);
  expect((await primrow.search()).total).toBe(3);
  expect(await primrow.autocomplete({ q: "lin" })).toEqual(
    await shop.get("autocomplete", { q: "lin", market }),
  );
  const collection = gid("Collection", 1);
  expect(numbersOf(await primrow.collection(collection))).toEqual([3, 1, 2]);
  expect(
    numbersOf(
      await primrow.collection(collection, {
        filters: { "filter.available": true },
        page: 1,
      }),
    ),
  ).toEqual([3, 1, 2]);
});

it("selects the values that the answer counts", async () => {
  const primrow = connect();
  const { filters = [] } = await primrow.search({ count: ["option.Color"] });
  const [color] = filters;
  const red = color?.values?.find(({ label }) => label === "Red");
  if (!color || !red) throw new Error("No count of the colors");
  // The name in the answer is the name of the parameter.
  const { total } = await primrow.search({ filters: { [color.filter]: red.value } });
  expect(total).toBe(red.count);
});

it("can use a different market or language in one request", async () => {
  const currencyOf = ({ products }: { products: { price?: { currency: string } }[] }) =>
    products[0]?.price?.currency;
  const primrow = connect();
  expect(currencyOf(await primrow.search())).toBe("GBP");
  expect(currencyOf(await primrow.search({ country: "FR" }))).toBe("EUR");
  expect(currencyOf(await primrow.search({ market: gid("Market", 2) }))).toBe("EUR");
  const inFrance = connect({ country: undefined, market: gid("Market", 2) });
  expect(currencyOf(await inFrance.search())).toBe("EUR");
  expect(currencyOf(await inFrance.search({ country: "GB" }))).toBe("GBP");
});

it("gives an error with the status and the reason of the API", async () => {
  const wrongKey = await connect({ key: "pk_wrong" })
    .search()
    .catch((error) => error);
  expect(wrongKey).toBeInstanceOf(sdk.PrimrowError);
  expect(wrongKey).toMatchObject({ status: 401, message: "The key is not valid" });
  const wrongPage = await connect()
    .search({ page: 0 })
    .catch((error) => error);
  expect(wrongPage).toMatchObject({ status: 400, message: expect.stringContaining("page") });

  const answer = (body: string, init: ResponseInit) => async () => new Response(body, init);
  const busy = { status: 503, headers: { "retry-after": "2" } };
  const asked = await connect({ fetch: answer('{"error":"Try again"}', busy) })
    .search()
    .catch((error) => error);
  expect(asked).toMatchObject({ status: 503, message: "Try again", retryAfter: 2 });
  // A proxy in front of the server does not answer with JSON.
  const proxy = await connect({ fetch: answer("<h1>Bad gateway</h1>", { status: 502 }) })
    .search()
    .catch((error) => error);
  expect(proxy).toBeInstanceOf(sdk.PrimrowError);
  expect(proxy).toMatchObject({ status: 502 });
});

it("stops an old request when the shopper writes the next letter", async () => {
  const controller = new AbortController();
  const old = connect().autocomplete({ q: "l" }, { signal: controller.signal });
  controller.abort();
  await expect(old).rejects.toMatchObject({ name: "AbortError" });
});

it("sends a public key without a second request of the browser, and hides a secret key", async () => {
  const requests: Request[] = [];
  const spy = async (...input: Parameters<typeof fetch>) => {
    const request = new Request(...input);
    requests.push(request);
    return fetch(request);
  };
  await connect({ fetch: spy }).search({ q: "linen" });
  await connect({ fetch: spy, key: shop.secretKey }).search({ q: "linen", rules: "draft" });
  const [asShopper, asMerchant] = requests;
  // A browser asks for permission before a request with a header, and does so for each new address.
  expect([...(asShopper?.headers.keys() ?? [])]).toEqual([]);
  expect(asMerchant?.url).not.toContain(shop.secretKey);
  expect(asMerchant?.headers.get("authorization")).toBe(`Bearer ${shop.secretKey}`);
});

it("is one small file for browsers and servers", async () => {
  expect(code).not.toMatch(/\bimport\b|\brequire\b|\bprocess\b|node:/);
  // The limit of the full storefront script is 20 KB.
  expect(gzipSync(code).length).toBeLessThan(1500);
  const { license, dependencies = {} } = JSON.parse(
    await readFile(new URL("package.json", PACKAGE), "utf8"),
  );
  expect(license).toBe("MIT");
  expect(dependencies).toEqual({});
});
