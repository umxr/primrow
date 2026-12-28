// UMA-350: for some search texts, a merchant shows a page and not a list of products.
import { afterAll, beforeAll, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

/** A change of the merchant must be visible in this time. */
const IN_TIME = { timeout: 10_000, interval: 200 };

/** The words of the public API. */
type Redirect = { queries: string[]; url: string };
type RedirectResults = Results & { redirect?: string };

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "redirects.myshopify.com", {
    locales: ["en", "fr"].map((locale) => ({ locale, published: true })),
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [
      { id: 1, title: "Delivery bag", variants: [{ value: "Default Title", price: 10 }] },
      { id: 2, title: "Shirt", variants: [{ value: "Default Title", price: 10 }] },
    ],
    collections: [{ id: 1, title: "All", productIds: [1, 2] }],
  });
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});
it("has an index of the store", { timeout: 60_000 }, async () => {
  const total = async () => ((await (await shop.search("search")).json()) as Results).total;
  await expect.poll(total, { timeout: 30_000 }).toBe(2);
});

async function save(redirects?: Redirect[]): Promise<number> {
  const saved = await shop.send("PUT", "rules/draft", { rules: [], redirects });
  expect(saved.status, await saved.clone().text()).toBe(200);
  const draft = (await saved.json()) as { version: number; redirects?: Redirect[] };
  expect(draft.redirects).toEqual(redirects);
  return draft.version;
}
const find = async (q: string, more: Parameters = {}) =>
  (await shop.get("search", { q, rules: "draft", ...more }, shop.secretKey)) as RedirectResults;

const PAGES: Redirect[] = [
  { queries: ["Delivery", "shipping costs"], url: "/pages/delivery?from=search#prices" },
  { queries: ["returns"], url: "https://help.example.com/returns" },
];

it("gives the address of the page together with the products", async () => {
  await save(PAGES);
  // The storefront can also show the products, for example when it has no pages.
  expect(await find("delivery")).toMatchObject({
    redirect: "/pages/delivery?from=search#prices",
    total: 1,
    products: [{ id: gid("Product", 1) }],
  });
  for (const [q, page] of [
    ["DELIVERY!", 0],
    ["Shipping cost", 0],
    ["return", 1],
  ] as const) {
    expect((await find(q)).redirect, q).toBe(PAGES[page]?.url);
  }
  for (const q of ["delivery bag", "shirt", ""]) {
    expect(await find(q), q).not.toHaveProperty("redirect");
  }
});

it("gives the address on each page of a search, but not in a different list", async () => {
  await save(PAGES);
  expect((await find("delivery", { page: "2", sort: "price_asc" })).redirect).toBe(PAGES[0]?.url);
  const draft = { rules: "draft" };
  const completions = await shop.get("autocomplete", { q: "delivery", ...draft }, shop.secretKey);
  expect(completions).not.toHaveProperty("redirect");
  const path = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;
  expect(await shop.get(path, draft, shop.secretKey)).not.toHaveProperty("redirect");
});

it("accepts two texts that are the same word only in German, and prefers the exact text", async () => {
  await save([
    { queries: ["print"], url: "/pages/print" },
    { queries: ["printer"], url: "/pages/printer" },
  ]);
  for (const locale of ["en", "de"]) {
    expect((await find("print", { locale })).redirect, locale).toBe("/pages/print");
    expect((await find("Printer", { locale })).redirect, locale).toBe("/pages/printer");
  }
  await save([{ queries: ["Gutschein"], url: "/pages/gutschein" }]);
  expect((await find("gutscheine", { locale: "de" })).redirect).toBe("/pages/gutschein");
  expect(await find("gutscheine", { locale: "en" })).not.toHaveProperty("redirect");
});

it("goes to the shoppers together with the rules", async () => {
  const shoppersGet = async () =>
    ((await shop.get("search", { q: "delivery" })) as RedirectResults).redirect;
  const version = await save(PAGES);
  expect(await shoppersGet()).toBeUndefined();
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  await expect.poll(shoppersGet, IN_TIME).toBe(PAGES[0]?.url);
  const old = await shop.send("GET", `rules/versions/${version}`);
  expect(await old.json()).toMatchObject({ redirects: PAGES });

  const next = await save();
  expect((await shop.send("POST", "rules/publish", { version: next })).status).toBe(200);
  await expect.poll(shoppersGet, IN_TIME).toBeUndefined();
});

it("refuses an address that is not a page, and keeps the old redirects", async () => {
  const version = await save(PAGES);
  const refuse = async (redirects: unknown) => {
    const response = await shop.send("PUT", "rules/draft", { rules: [], redirects });
    expect(response.status, JSON.stringify(redirects).slice(0, 200)).toBe(400);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/./) });
  };
  for (const url of [
    "",
    "pages/delivery",
    // A page must not start a script, and "/" must stay on the domain of the storefront.
    "javascript:alert(1)",
    " javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:x",
    "//example.com/pages",
    "/\\example.com",
    "/\t/example.com",
    "\\\\example.com",
    // The path of these is "//example.com", which is a different site for a storefront that uses it.
    "/.//example.com",
    "/pages/..//example.com",
    "http://example.com",
    "https:example.com",
    "https://",
    "https://user:password@example.com",
    "ftp://example.com",
    "/pages/a b",
    "/pages/\u0000",
    "/pages/\ud800",
    `/${"x".repeat(2001)}`,
  ]) {
    await refuse([{ queries: ["delivery"], url }]);
  }
  const url = "/pages/delivery";
  const many = (length: number) => Array.from({ length }, (_, index) => `text ${index}`);
  for (const redirects of [
    url,
    [{ url }],
    [{ queries: [], url }],
    [{ queries: [" "], url }],
    [{ queries: many(51), url }],
    [{ queries: ["delivery"] }],
    [{ queries: ["delivery"], url, status: 301 }],
    // Two pages for one text.
    [
      { queries: ["delivery"], url },
      { queries: ["Deliveries"], url: "/pages/other" },
    ],
    many(1001).map((query) => ({ queries: [query], url })),
  ]) {
    await refuse(redirects);
  }
  expect(await (await shop.send("GET", "rules/draft")).json()).toMatchObject({
    version,
    redirects: PAGES,
  });
  await save([{ queries: ["help"], url: "HTTPS://help.example.com/a//b" }]);
  expect((await find("help")).redirect).toBe("HTTPS://help.example.com/a//b");
  await save([{ queries: ["été"], url: "/pages/%C3%A9t%C3%A9" }]);
  expect((await find("ete", { locale: "fr" })).redirect).toBe("/pages/%C3%A9t%C3%A9");
});
