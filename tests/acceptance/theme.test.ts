// UMA-312: a theme of Shopify shows the products of Primrow, and those of Shopify without Primrow.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { connectDatabase } from "../../apps/server/src/database.ts";
import {
  createCatalog,
  createKeys,
  migrate,
  type Product,
  type StoreId,
} from "../../packages/core/src/index.ts";
import { startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { EXTENSION, startTheme, type Theme } from "./theme.ts";

const WAIT = { timeout: 5000 };
const MARKET = "gid://shopify/Market/1";
const [SUMMER, SOCKS] = [11, 12];
const ATTACK = `Scarf <img src=x onerror="document.title='attack'">`;
const SHIRTS = ["Linen shirt", "Linen shirt blue", ATTACK];
const TITLES = [...SHIRTS, ...Array.from({ length: 50 }, (_, i) => `Sock ${i + 10}`)];
const handleOf = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const idOf = (title: string) => `gid://shopify/Product/${TITLES.indexOf(title) + 1}`;

const toProduct = (title: string, index: number): Product => {
  const price = { amount: index === 0 ? "1234.50" : `${100 - index}.00`, currency: "EUR" };
  return {
    id: idOf(title),
    handle: { en: handleOf(title) },
    title: { en: title },
    description: { en: "" },
    vendor: "Example",
    productType: { en: "" },
    tags: [],
    images: [{ url: `https://cdn.example.com/${index}.jpg?v=1` }],
    publishedIn: [MARKET],
    metafields: {},
    variants: [
      {
        id: `gid://shopify/ProductVariant/${index + 1}`,
        sku: "",
        available: index !== 1,
        options: [],
        prices: {
          [MARKET]: index === 1 ? { ...price, compareAt: "120.00" } : price,
        },
      },
    ],
  };
};

let database: TestDatabase;
let pool: ReturnType<typeof connectDatabase>;
let server: PrimrowServer;
let browser: Browser;
let theme: Theme;
let shop: Awaited<ReturnType<typeof startTheme>>;
let connection: { url: string; key: string };

const collection = (id: number) => `gid://shopify/Collection/${id}`;

beforeAll(async () => {
  browser = await startBrowser();
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  pool = connectDatabase(database.url);
  await migrate(pool);
  const catalog = createCatalog(pool);
  const id: StoreId = await catalog.createStore({ defaultLocale: "en" });
  const store = catalog.forStore(id);
  await store.saveMarkets([{ id: MARKET, currency: "EUR", countries: ["FR"] }]);
  await store.saveProducts(TITLES.map(toProduct));
  await store.saveCollections([
    { id: collection(SUMMER), title: { en: "Summer" }, productIds: SHIRTS.map(idOf) },
    { id: collection(SOCKS), title: { en: "Socks" }, productIds: TITLES.slice(3).map(idOf) },
  ]);
  server = await createPrimrowServer(database.url, "http://127.0.0.1:1", engine.url);
  await server.start();
  const keys = createKeys(pool);
  const { key } = await keys.create(id, { type: "public", name: "Theme" });
  const { key: secret } = await keys.create(id, { type: "secret", name: "Test" });
  connection = { url: server.url, key };
  const send = async (method: string, path: string, body: object) => {
    const answer = await fetch(`${server.url}/v1/${path}`, {
      method,
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(answer.status).toBe(200);
    return (await answer.json()) as { version: number };
  };
  const { version } = await send("PUT", "rules/draft", {
    rules: [{ collections: [collection(SUMMER)], pin: [idOf(ATTACK)] }],
    redirects: [{ queries: ["delivery"], url: "/pages/delivery" }],
  });
  await send("POST", "rules/publish", { version });

  const layout = await readFile(new URL("./theme.html", import.meta.url), "utf8");
  // Shopify has a different order, so that a test sees which products the page shows.
  const products = TITLES.toReversed().map((title) => ({
    handle: handleOf(title),
    title,
    price: 100,
  }));
  const collections = { summer: SUMMER, socks: SOCKS, all: 0 };
  theme = { connection, products, collections, country: "FR", language: "fr", layout };
  shop = await startTheme(theme);
  const first = async () => {
    const query = new URLSearchParams({ key, market: MARKET, locale: "en" });
    const list = encodeURIComponent(collection(SUMMER));
    const answer = await fetch(`${server.url}/v1/collections/${list}/products?${query}`);
    return ((await answer.json()) as { products?: { id: string }[] }).products?.[0]?.id;
  };
  await vi.waitFor(async () => expect(await first()).toBe(idOf(ATTACK)), { timeout: 30_000 });
}, 120_000);
afterAll(async () => {
  await Promise.all([browser?.close(), shop?.close(), server?.crash(), pool?.end()]);
  await database?.stop();
});

let context: BrowserContext;
let page: Page;
let errors: string[];
/** The requests to Primrow. */
let requests: string[];
async function open(options: Parameters<Browser["newContext"]>[0] = {}) {
  context = await browser.newContext(options);
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (one) => {
    if (one.url().startsWith(server.url)) requests.push(one.url());
  });
  await context.route("https://cdn.example.com/**", (route) => route.fulfill({ body: "" }));
}
beforeEach(async () => {
  [errors, requests] = [[], []];
  theme.connection = connection;
  await open();
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

const go = (path: string) => page.goto(shop.url + path);
/** The products that the shopper sees. */
const titles = () => page.getByRole("listitem").getByRole("heading").allTextContents();
const waitForTitles = (expected: string[]) =>
  vi.waitFor(async () => expect((await titles()).map((one) => one.trim())).toEqual(expected), WAIT);
const byPrice = [...SHIRTS.slice(1).toReversed(), "Linen shirt"];
const link = (name: string) => page.getByRole("link", { name, exact: true });
const FROM_SHOPIFY = [ATTACK, "Linen shirt blue", "Linen shirt"];

it("shows the products of a search, with the prices of the country", async () => {
  await go("/search?q=linen&utm_source=mail");
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  const [first, second] = [0, 1].map((at) => page.getByRole("listitem").nth(at));
  await first?.getByText(/^1\s234,50\s€$/).waitFor();
  await second?.getByText(/^99,00\s€$/).waitFor();
  await second?.getByText(/^120,00\s€$/).waitFor();
  await second?.getByText("Épuisé").waitFor();
  expect(await first?.getByText("Épuisé").count()).toBe(0);
  await page.getByRole("status").getByText("Produits : 2").waitFor();
  expect(await first?.getByRole("img").count()).toBe(0);
  expect(await first?.locator("img").getAttribute("src")).toContain("0.jpg?v=1&width=");
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toContain("utm_source");
  await first?.getByRole("link").click();
  await page.waitForURL(`${shop.url}/products/linen-shirt`);
});

it("shows a collection in the order of the merchant, and sorts it", async () => {
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  expect(await page.title()).toBe("Shop");
  const sort = page.getByRole("combobox", { name: "Trier par" });
  await sort.focus();
  await sort.selectOption({ label: "Prix : croissant" });
  await waitForTitles(byPrice);
  expect(page.url()).toBe(`${shop.url}/collections/summer?sort=price_asc`);
  expect(await sort.evaluate((one) => one === document.activeElement)).toBe(true);

  // The address keeps the order.
  await page.reload();
  await waitForTitles(byPrice);
  expect(await sort.inputValue()).toBe("price_asc");
  await sort.selectOption({ index: 0 });
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  expect(page.url()).toBe(`${shop.url}/collections/summer`);

  await go("/collections/all");
  await page.getByRole("status").getByText("Produits : 53").waitFor();
});

it("shows each page of a long list, and goes back", async () => {
  const pageOf = (number: number) => TITLES.slice(3).slice((number - 1) * 24, number * 24);
  await go("/collections/socks");
  await waitForTitles(pageOf(1));
  expect(await link("Page précédente").count()).toBe(0);
  await link("Page suivante").click();
  await waitForTitles(pageOf(2));
  expect(page.url()).toBe(`${shop.url}/collections/socks?page=2`);
  // A person without a mouse continues at the start of the list.
  expect(await page.getByRole("status").evaluate((one) => one === document.activeElement)).toBe(
    true,
  );
  await link("Page suivante").click();
  await waitForTitles(pageOf(3));
  expect(await link("Page suivante").count()).toBe(0);
  await page.goBack();
  await waitForTitles(pageOf(2));
  // A new order starts at the first page.
  await page.getByRole("combobox").selectOption("price_desc");
  await waitForTitles(pageOf(1));
  expect(page.url()).toBe(`${shop.url}/collections/socks?sort=price_desc`);
});

it("tells that no product has all the words, and shows a page in place of products", async () => {
  const partial = page.getByText("Aucun produit ne contient tous ces mots");
  await go("/search?q=linen");
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  expect(await partial.isVisible()).toBe(false);
  await go("/search?q=linen+shirt+zebra+umbrella");
  await partial.waitFor();
  await go("/search?q=qqqqqqqq");
  await page.getByRole("status").getByText("Aucun produit").waitFor();
  expect(await titles()).toEqual([]);
  await go("/search?q=delivery");
  await page.waitForURL(`${shop.url}/pages/delivery`);
});

it("shows the products of Shopify when Primrow does not answer", async () => {
  const primrow = `${server.url}/**`;
  const expectShopify = async () => {
    await waitForTitles(FROM_SHOPIFY.slice(1));
    await page.getByText("Shopify 1.00").first().waitFor();
    expect(await page.getByRole("combobox").count()).toBe(0);
  };
  for (const fail of [
    (route: { abort(): Promise<void> }) => route.abort(),
    // No answer.
    () => {},
  ]) {
    await context.route(primrow, fail);
    await go("/search?q=linen");
    await expectShopify();
    await context.unroute(primrow);
  }
  // An order that Primrow does not know, and a wrong key.
  await go("/search?q=linen&sort=unknown");
  await expectShopify();
  theme.connection = { ...connection, key: "pk_unknown" };
  await go("/search?q=linen");
  await expectShopify();
  // The merchant did not connect the app.
  theme.connection = undefined;
  await go("/search?q=linen");
  await expectShopify();
  theme.connection = connection;
  // The browser cannot get the script.
  await context.route("**/assets/*.js", (route) => route.abort());
  await go("/search?q=linen");
  await expectShopify();
  await context.unroute("**/assets/*.js");

  // The next page of Shopify, when Primrow stops while the shopper is on the page.
  await go("/collections/socks");
  await waitForTitles(TITLES.slice(3, 27));
  await context.route(primrow, (route) => route.abort());
  await link("Page suivante").click();
  await waitForTitles(theme.products.slice(24, 48).map(({ title }) => title));
  expect(page.url()).toBe(`${shop.url}/collections/socks?page=2`);
});

it("operates without JavaScript", async () => {
  await context.close();
  await open({ javaScriptEnabled: false });
  await go("/collections/socks");
  await waitForTitles(theme.products.slice(0, 24).map(({ title }) => title));
  await link("Page suivante").click();
  await waitForTitles(theme.products.slice(24, 48).map(({ title }) => title));
});

it("lets a developer replace the card and the full list", async () => {
  const { layout } = theme;
  try {
    theme.layout = layout.replace(
      "{block}",
      `<template id="primrow-card"><li><h4 data-field="title"></h4><b>Own</b></li></template>{block}`,
    );
    await go("/collections/summer");
    await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
    expect(await page.getByText("Own", { exact: true }).count()).toBe(3);

    theme.layout = layout.replace(
      "{block}",
      `<script>customElements.define("primrow-results", class extends HTMLElement {
        connectedCallback() { this.replaceChildren("Own list of " + this.dataset.collection); }
      });</script>{block}`,
    );
    await go("/collections/summer");
    await page.getByText(`Own list of ${collection(SUMMER)}`).waitFor();
    expect(requests).toHaveLength(1);
  } finally {
    theme.layout = layout;
  }
});

it("is small, usable on a phone, and has only files that Shopify accepts", async () => {
  await context.close();
  await open({ viewport: { width: 360, height: 740 }, hasTouch: true });
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(client);

  const files = await readdir(EXTENSION, { recursive: true, withFileTypes: true });
  let size = 0;
  for (const file of files.filter((one) => one.isFile())) {
    const folder = file.parentPath.slice(EXTENSION.length + 1);
    if (!folder) continue;
    expect(["assets", "blocks", "snippets", "locales"]).toContain(folder);
    if (file.name.endsWith(".js")) {
      size += gzipSync(await readFile(join(file.parentPath, file.name))).length;
    }
  }
  expect(size).toBeGreaterThan(500);
  expect(size).toBeLessThan(20_000);
});
