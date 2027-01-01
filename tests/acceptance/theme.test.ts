// UMA-312: a theme of Shopify shows the products of Primrow, and those of Shopify without Primrow.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Browser, BrowserContext, Locator, Page, Request } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { connectDatabase } from "../../apps/server/src/database.ts";
import {
  createCatalog,
  createKeys,
  migrate,
  type Product,
  type StoreId,
} from "../../packages/core/src/index.ts";
import type { SearchResults } from "../../packages/sdk/src/index.ts";
import { isSafari, startBrowser } from "./browser.ts";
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

const COLORS = [
  { en: "Red", fr: "Rouge" },
  { en: "Blue", fr: "Bleu" },
  { en: "<i>Green</i>", fr: "<i>Vert</i>" },
];

const toProduct = (title: string, index: number): Product => {
  const price = { amount: index === 0 ? "1234.50" : `${100 - index}.00`, currency: "EUR" };
  return {
    id: idOf(title),
    handle: { en: handleOf(title) },
    title: { en: title },
    description: { en: "" },
    vendor: "Example",
    productType: { en: index < 3 ? "Cloth" : "" },
    tags: index < 3 ? [] : [`Tag ${index + 7}`],
    images: [
      {
        url: `https://cdn.example.com/${index}.jpg?v=1`,
        ...(index === 1 && { alt: { en: "A blue shirt" } }),
      },
    ],
    publishedIn: [MARKET],
    metafields: {},
    variants: [
      {
        id: `gid://shopify/ProductVariant/${index + 1}`,
        sku: "",
        available: index !== 1,
        options:
          index < 3 ? [{ name: { en: "Color", fr: "Couleur" }, value: COLORS[index] ?? {} }] : [],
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
let usual: Theme;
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
  await store.saveMarkets([{ id: MARKET, currency: "EUR", countries: ["FR", "CH"] }]);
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
  const filters = ["option.Color", "available", "price", "vendor", "tag"].map((name) => ({ name }));
  const { version } = await send("PUT", "rules/draft", {
    filters,
    rules: [{ collections: [collection(SUMMER)], pin: [idOf(ATTACK)] }],
    redirects: [
      { queries: ["delivery"], url: "/pages/delivery" },
      { queries: ["loop"], url: "/search?q=loop" },
      { queries: ["sock"], url: "/search?q=socks" },
      { queries: ["north"], url: "/search?q=south" },
      { queries: ["south"], url: "/search?q=north" },
      { queries: ["spring"], url: "/search?q=autumn" },
      { queries: ["autumn"], url: "/search?q=winter" },
      { queries: ["winter"], url: "/search?q=spring" },
      { queries: ["sale"], url: "/search?q=linen" },
      { queries: ["home"], url: "/fr?from=search" },
    ],
  });
  await send("POST", "rules/publish", { version });

  const layout = await readFile(new URL("./theme.html", import.meta.url), "utf8");
  // Shopify has a different order, so that a test sees which products the page shows.
  const products = TITLES.toReversed().map((title) => ({
    handle: handleOf(title),
    title,
    price: 100,
  }));
  const collections = { summer: SUMMER, socks: SOCKS, all: 0, vendors: 0, types: 0 };
  usual = {
    connection,
    products,
    collections,
    country: "FR",
    language: "fr",
    root: "/",
    settings: {},
    layout,
  };
  theme = { ...usual };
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
/** The pages of the shop that the browser loaded. */
let loads: string[];
async function open(options: Parameters<Browser["newContext"]>[0] = {}) {
  context = await browser.newContext(options);
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (one) => {
    if (one.url().startsWith(server.url)) requests.push(one.url());
    if (one.isNavigationRequest()) loads.push(one.url().slice(shop.url.length));
  });
  await context.route("https://cdn.example.com/**", (route) => route.fulfill({ body: "" }));
}
beforeEach(async () => {
  [errors, requests, loads] = [[], [], []];
  Object.assign(theme, usual);
  await open();
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

const go = (path: string) => page.goto(shop.url + path);
/** The products that the shopper sees. */
const titles = () => page.getByRole("listitem").getByRole("heading").allTextContents();
const waitForTitles = (expected: string[], wait = WAIT) =>
  vi.waitFor(async () => expect((await titles()).map((one) => one.trim())).toEqual(expected), wait);
/** The products on one page of the collection "socks". */
const socks = (number: number) => TITLES.slice(3).slice((number - 1) * 24, number * 24);
const shopify = (number: number) =>
  theme.products.slice((number - 1) * 24, number * 24).map(({ title }) => title);
/** Lets a wrong script show its fault, such as a page that loads again. */
const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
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
  await second?.getByRole("img", { name: "A blue shirt" }).waitFor();
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toContain("utm_source");
  await first?.getByRole("link").click();
  await page.waitForURL(`${shop.url}/products/linen-shirt`);

  theme.country = "CH";
  await go("/search?q=linen");
  // Safari writes the currency first.
  await page.getByText(/^(1.234\.50\s€|€\s1.234\.50)$/).waitFor();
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
  await go("/collections/socks");
  await waitForTitles(socks(1));
  expect(await link("Page précédente").count()).toBe(0);
  await link("Page suivante").click();
  await waitForTitles(socks(2));
  expect(page.url()).toBe(`${shop.url}/collections/socks?page=2`);
  // A person without a mouse continues at the start of the list.
  expect(await page.getByRole("status").evaluate((one) => one === document.activeElement)).toBe(
    true,
  );
  await link("Page suivante").click();
  await waitForTitles(socks(3));
  expect(await link("Page suivante").count()).toBe(0);
  await page.goBack();
  await waitForTitles(socks(2));
  // A new order starts at the first page.
  await page.getByRole("combobox").selectOption("price_desc");
  await waitForTitles(socks(1));
  expect(page.url()).toBe(`${shop.url}/collections/socks?sort=price_desc`);

  // An old link to a page that is not there now.
  await go("/collections/socks?page=99");
  await page.getByRole("status").getByText("Produits : 50").waitFor();
  expect(await link("Page suivante").count()).toBe(0);
  await link("Page précédente").click();
  await waitForTitles(socks(3));
  // Primrow gives the first 10,000 products only, and page 417 has products after them.
  await context.route(`${server.url}/**`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), total: 10_050 } });
  });
  await go("/collections/all?page=416");
  await page.getByRole("status").getByText("Produits : 10050").waitFor();
  expect(await link("Page suivante").count()).toBe(0);
  expect(await link("Page précédente").getAttribute("href")).toContain("page=415");
});

it("filters the products, and keeps the filters in the address", async () => {
  const merchant = [ATTACK, "Linen shirt", "Linen shirt blue"];
  await go("/collections/summer?utm_source=mail");
  await waitForTitles(merchant);
  const colors = page.getByRole("group", { name: "Couleur" });
  const [red, blue] = ["Rouge (1)", "Bleu (1)"].map((name) => colors.getByLabel(name));
  // The name of a value is not HTML.
  await colors.getByLabel("<i>Vert</i> (1)").waitFor();
  await page.getByRole("group", { name: "Marque" }).getByLabel("Example (3)").waitFor();
  await page.getByLabel("En stock (2)").waitFor();

  await red?.focus();
  await page.keyboard.press("Space");
  await waitForTitles(["Linen shirt"]);
  expect(page.url()).toBe(`${shop.url}/collections/summer?utm_source=mail&filter.option.Color=Red`);
  await page.getByRole("status").getByText("Produits : 1").waitFor();
  // A person without a mouse continues at the same place.
  expect(await red?.evaluate((one) => one === document.activeElement)).toBe(true);
  await blue?.check();
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  await page.getByText("Filtres (2)").waitFor();
  await page.goBack();
  await waitForTitles(["Linen shirt"]);
  expect([await red?.isChecked(), await blue?.isChecked()]).toEqual([true, false]);
  await page.reload();
  await waitForTitles(["Linen shirt"]);
  expect(await red?.isChecked()).toBe(true);
  await link("Tout effacer").click();
  await waitForTitles(merchant);
  expect(page.url()).toBe(`${shop.url}/collections/summer?utm_source=mail`);
  expect(await link("Tout effacer").count()).toBe(0);

  // A price, also when the shopper exchanges the two numbers.
  const prices = page.getByRole("group", { name: "Prix" });
  await prices.getByLabel("Minimum").fill("1300");
  const steps = await page.evaluate(() => history.length);
  await prices.getByLabel("Minimum").press("Enter");
  await page.getByRole("status").getByText("Aucun produit").waitFor();
  // Without a field for a number, the key "Enter" sends the form.
  await page.locator("primrow-results form").evaluate((one) => {
    if (one instanceof HTMLFormElement) one.requestSubmit();
  });
  expect(await page.evaluate(() => history.length)).toBe(steps + 1);
  await prices.getByLabel("Maximum").fill("98.5");
  await prices.getByLabel("Maximum").press("Tab");
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  expect(page.url()).toContain("filter.price.min=98.5&filter.price.max=1300");
  await prices.getByLabel("Maximum").fill("");
  await prices.getByLabel("Maximum").press("Tab");
  await vi.waitFor(() => expect(page.url()).not.toContain("price.max"), WAIT);
  expect(loads).toHaveLength(2);

  // A new filter starts at the first page, and keeps the order.
  await go("/collections/all?page=2&sort=price_asc&filter.type=");
  await page.getByLabel("Example (53)").check();
  await vi.waitFor(() => expect(page.url()).toContain("filter.vendor=Example"), WAIT);
  expect(page.url()).toContain("sort=price_asc");
  expect(page.url()).not.toContain("page=");
});

/** Delays the answers of Primrow. */
const delay = (part: RegExp, time: number) =>
  context.route(part, async (route) => {
    await pause(time);
    await route.continue().catch(() => {});
  });

it("does not use a number before the shopper completes it", async () => {
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  await delay(/price/, 400);
  const prices = page.getByRole("group", { name: "Prix" });
  const [min, max] = [prices.getByLabel("Minimum"), prices.getByLabel("Maximum")];
  await min.fill("99");
  await min.press("Tab");
  await page.keyboard.type("1");
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  await pause(300);
  await page.keyboard.type("50");
  await page.keyboard.press("Enter");
  await waitForTitles(["Linen shirt blue"]);
  expect(page.url()).toContain("?filter.price.min=99&filter.price.max=150");

  // The fields show the address, also after an exchange and after "back".
  await max.fill("98");
  await max.press("Enter");
  await waitForTitles([ATTACK, "Linen shirt blue"]);
  expect(page.url()).toContain("?filter.price.min=98&filter.price.max=99");
  expect([await min.inputValue(), await max.inputValue()]).toEqual(["98", "99"]);
  await page.goBack();
  await waitForTitles(["Linen shirt blue"]);
  expect([await min.inputValue(), await max.inputValue()]).toEqual(["99", "150"]);

  // A text without "Enter" does not cancel "back".
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  await page.getByLabel("En stock (2)").check();
  await waitForTitles([ATTACK, "Linen shirt"]);
  await min.fill("15");
  await page.goBack();
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  await pause(300);
  await min.press("Tab");
  await pause(300);
  expect(page.url()).toBe(`${shop.url}/collections/summer`);
  expect(await min.inputValue()).toBe("");
});

it("moves a range of prices up and down", async () => {
  await go("/collections/summer?filter.price.min=90&filter.price.max=98");
  await waitForTitles([ATTACK]);
  const prices = page.getByRole("group", { name: "Prix" });
  const [min, max] = [prices.getByLabel("Minimum"), prices.getByLabel("Maximum")];
  // The name of a field is above it, and not above the other field.
  for (const [name, field] of [
    ["Minimum", min],
    ["Maximum", max],
  ] as const) {
    const [text, place] = [await prices.getByText(name).boundingBox(), await field.boundingBox()];
    expect((text?.y ?? 0) + (text?.height ?? 0)).toBeLessThanOrEqual((place?.y ?? 0) + 1);
  }
  requests = [];
  await min.fill("99");
  await page.keyboard.press("Tab");
  await pause(300);
  // The lowest price is above the highest price now, but the shopper is not ready.
  expect(requests).toEqual([]);
  await page.keyboard.type("2000");
  await page.keyboard.press("Enter");
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  expect(page.url()).toContain("?filter.price.min=99&filter.price.max=2000");
  expect(requests).toHaveLength(1);

  await max.fill("98");
  await page.keyboard.press("Shift+Tab");
  await pause(300);
  await page.keyboard.type("90");
  // To leave the two fields is sufficient.
  await page.keyboard.press("Shift+Tab");
  await waitForTitles([ATTACK]);
  expect(page.url()).toContain("?filter.price.min=90&filter.price.max=98");

  // A click on the name of the other field.
  await min.fill("99");
  await prices.getByText("Maximum").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("2000");
  await page.getByLabel(/^En stock/).check();
  await waitForTitles(["Linen shirt"]);
  expect(page.url()).toContain("?filter.price.min=99&filter.price.max=2000&filter.available=true");
  // The same number again is not a new step.
  const steps = await page.evaluate(() => history.length);
  await min.fill("99");
  await min.press("Enter");
  await pause(200);
  expect(await page.evaluate(() => history.length)).toBe(steps);
  // The shopper leaves the fields with exchanged numbers.
  await min.fill("3000");
  await page.getByRole("heading", { name: "Products" }).click();
  await vi.waitFor(() => expect(page.url()).toContain("price.min=2000"), WAIT);
  expect(page.url()).toContain("price.max=3000");
  await page.getByRole("status").getByText("Aucun produit").waitFor();
  expect([await min.inputValue(), await max.inputValue()]).toEqual(["2000", "3000"]);
});

it("keeps the place in a long list of values, and the focus", async () => {
  await go("/collections/socks?filter.tag=Nothing&filter.tag=Tag+11");
  await waitForTitles(["Sock 11"]);
  const tags = page.getByRole("group", { name: "Étiquette" });
  const last = tags.getByLabel("Tag 59 (1)");
  await last.scrollIntoViewIfNeeded();
  const top = () => tags.evaluate((one) => one.scrollTop);
  const before = await top();
  expect(before).toBeGreaterThan(200);
  await last.focus();
  await page.keyboard.press("Space");
  await page.getByRole("status").getByText("Produits : 2").waitFor();
  expect(await top()).toBe(before);
  expect(await last.evaluate((one) => one === document.activeElement)).toBe(true);

  // This value goes away, because no product has it.
  await tags.getByLabel("Nothing (0)").focus();
  await page.keyboard.press("Space");
  await vi.waitFor(async () => expect(await tags.getByLabel("Nothing").count()).toBe(0), WAIT);
  expect(await tags.evaluate((one) => one === document.activeElement)).toBe(true);
});

it("keeps each click, also while Primrow prepares an answer", async () => {
  await go("/collections/summer?filter.option.Color=Red&filter.type=&utm_source=a%20b");
  await waitForTitles(["Linen shirt"]);
  await page.getByText("Filtres (1)").waitFor();
  await delay(/v1/, 1000);
  await link("Tout effacer").click();
  await page.getByLabel(/^En stock/).check();
  expect(await titles()).toHaveLength(1);
  await waitForTitles([ATTACK, "Linen shirt"]);
  expect(page.url()).not.toContain("Color");
  expect(await page.getByLabel("Rouge (1)").isChecked()).toBe(false);

  // The block does not show this filter, and a page after the first one.
  await go("/collections/all?filter.type=Cloth&page=2");
  await page.getByRole("status").getByText("Produits : 3").waitFor();
  await page.getByLabel("En stock (2)").check();
  await vi.waitFor(() => expect(page.url()).toContain("available=true"), WAIT);
  expect(page.url()).toContain("filter.type=Cloth");
  await page.goBack();
  await vi.waitFor(() => expect(page.url()).toContain("page=2"), WAIT);
  await link("Tout effacer").click();
  await page.getByRole("status").getByText("Produits : 53").waitFor();
  expect(page.url()).toBe(`${shop.url}/collections/all`);
});

it("keeps a number when the next click is on a link", async () => {
  await go("/collections/socks");
  await waitForTitles(socks(1));
  await delay(/v1/, 300);
  const prices = page.getByRole("group", { name: "Prix" });
  const [min, max] = [prices.getByLabel("Minimum"), prices.getByLabel("Maximum")];
  await max.fill("80");
  await link("Page suivante").click();
  await page.getByRole("status").getByText("Produits : 33").waitFor();
  // The second page of the old list has no use. The new list starts at its first page.
  expect(page.url()).toBe(`${shop.url}/collections/socks?filter.price.max=80`);
  expect(await max.inputValue()).toBe("80");

  // A wrong number is not in the address, and "Clear all" also removes it.
  await min.fill("-5");
  await min.press("Enter");
  await link("Tout effacer").click();
  await page.getByRole("status").getByText("Produits : 50").waitFor();
  expect([await min.inputValue(), await max.inputValue()]).toEqual(["", ""]);

  // An answer that is on its way does not bring an old number back.
  await go("/collections/socks?filter.price.max=80");
  await page.getByRole("status").getByText("Produits : 33").waitFor();
  await link("Tout effacer").click();
  await min.fill("60");
  await min.press("Enter");
  await page.getByRole("status").getByText("Produits : 38").waitFor();
  expect(page.url()).toBe(`${shop.url}/collections/socks?filter.price.min=60`);
});

it("sends only values that Primrow accepts", async () => {
  await go("/collections/socks");
  await waitForTitles(socks(1));
  const prices = page.getByRole("group", { name: "Prix" });
  const [min, max] = [prices.getByLabel("Minimum"), prices.getByLabel("Maximum")];
  expect(await min.getAttribute("placeholder")).toBe("48.00");
  await max.fill("1e2");
  await max.press("Enter");
  await vi.waitFor(() => expect(page.url()).toContain("filter.price.max=100"), WAIT);
  requests = [];
  await min.fill("-5");
  await min.press("Tab");
  await pause(300);
  // The browser shows its message at the field.
  expect(await min.evaluate((one) => one === document.activeElement)).toBe(true);
  expect(requests).toEqual([]);
  expect(page.url()).not.toContain("min");
  // 50 values at most.
  const tags = TITLES.slice(3, 52).map((_, at) => `filter.tag=Tag+${at + 10}`);
  await go(`/collections/socks?${tags.join("&")}`);
  await page.getByRole("status").getByText("Produits : 49").waitFor();
  await page.getByLabel("Tag 59 (1)").check();
  await page.getByRole("status").getByText("Produits : 50").waitFor();
  expect(await page.getByLabel("En stock").isDisabled()).toBe(true);
  expect(await page.getByLabel("Tag 59 (1)").isEnabled()).toBe(true);
  expect([await min.isDisabled(), await max.isDisabled()]).toEqual([true, true]);
  expect(loads).toHaveLength(2);
  // Two clicks before the answer.
  await page.goBack();
  await page.getByRole("status").getByText("Produits : 49").waitFor();
  await delay(/v1/, 300);
  await page.getByLabel("Tag 59 (1)").check();
  await page.getByLabel(/^En stock/).click();
  await page.getByRole("status").getByText("Produits : 50").waitFor();
  expect(page.url()).not.toContain("available");
  expect(await page.getByLabel(/^En stock/).isChecked()).toBe(false);
  expect(loads).toHaveLength(2);
  // 10 filters at most. The two numbers of a price are one filter.
  const others = Array.from({ length: 10 }, (_, at) => `filter.option.Size+${at}=M`);
  await go(`/collections/summer?${others.join("&")}`);
  await page.getByText("Filtres (10)").waitFor();
  expect([await min.isDisabled(), await max.isDisabled()]).toEqual([true, true]);
  await go(`/collections/summer?${others.slice(1).join("&")}&filter.price.min=1`);
  await page.getByText("Filtres (10)").waitFor();
  expect([await min.isDisabled(), await max.isDisabled()]).toEqual([false, false]);
});

/** Changes the answers of Primrow. The shopper can also be in a country without a market. */
const changeAnswers = (change: (answer: SearchResults) => object) =>
  context.route(`${server.url}/v1/collections/**`, async (route) => {
    const url = route
      .request()
      .url()
      .replace(/country=\w+/, "country=FR");
    const response = await route.fetch({ url });
    const answer = (await response.json()) as SearchResults;
    await route.fulfill({ response, json: { ...answer, ...change(answer) } });
  });

it("tells the currency of a price, and its usual decimals", async () => {
  const prices = page.getByRole("group", { name: "Prix" });
  const field = (name: string) => prices.getByRole("spinbutton", { name, exact: true });
  const hintsOf = (fields: Locator) =>
    fields.evaluateAll((all) => all.map((one) => (one as HTMLInputElement).placeholder));
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  // A screen reader says the currency, because it is in the name of the field.
  const [min, max] = [field("Minimum (€)"), field("Maximum (€)")];
  expect(await hintsOf(prices.getByRole("spinbutton"))).toEqual(["98.00", "1234.50"]);
  // The number of the shopper stays as it is, and the address has no currency.
  await max.fill("98.5");
  await max.press("Enter");
  await waitForTitles([ATTACK]);
  expect(page.url()).toBe(`${shop.url}/collections/summer?filter.price.max=98.5`);
  expect(await max.inputValue()).toBe("98.5");
  // No product tells the currency now.
  await max.fill("1");
  await max.press("Enter");
  await page.getByRole("status").getByText("Aucun produit").waitFor();
  expect([await min.isVisible(), await max.inputValue()]).toEqual([true, "1"]);

  // The yen has no decimals, and the power of a lens has no currency.
  await changeAnswers(({ products }) => ({
    products: products.map((one) => ({
      ...one,
      price: { min: "1700", max: "1700", currency: "JPY" },
    })),
    filters: [
      { filter: "filter.price", min: 1700, max: 21000 },
      { filter: "filter.number.power", min: -1.5, max: 4 },
    ],
  }));
  await go("/collections/summer");
  await field("Minimum (JPY)").waitFor();
  expect(await hintsOf(prices.getByRole("spinbutton"))).toEqual(["1700", "21000"]);
  const power = page.getByRole("group", { name: "power" });
  await power.getByRole("spinbutton", { name: "Minimum", exact: true }).waitFor();
  expect(await hintsOf(power.getByRole("spinbutton"))).toEqual(["-1.5", "4"]);
});

it("gives a hint for a price that the shopper can write, in each language of the shop", async () => {
  // The browser reads a number in its own language, which is English here. A shop can have a comma,
  // other digits, or a symbol that nobody can see.
  for (const [language, country, currency, sign] of [
    ["fr", "FR", "EUR", "€"],
    ["ar", "EG", "EUR", "€"],
    ["fa", "IR", "EUR", "€"],
    ["pt-PT", "CV", "CVE", "CVE"],
  ] as const) {
    await changeAnswers(({ products }) => ({
      products: products.map((one) => ({ ...one, price: one.price && { ...one.price, currency } })),
    }));
    Object.assign(theme, { language, country });
    await go("/collections/summer");
    await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
    const fields = page.locator("input[type=number]");
    const names = await fields.evaluateAll((all) =>
      all.map((one) => (one as HTMLInputElement).labels?.[0]?.textContent?.replace(/^.* /, "")),
    );
    expect(names, language).toEqual([`(${sign})`, `(${sign})`]);
    const hint = await fields.first().getAttribute("placeholder");
    await fields.last().focus();
    await page.keyboard.type(hint ?? "");
    await page.keyboard.press("Enter");
    await waitForTitles([ATTACK]);
    expect(page.url(), language).toBe(`${shop.url}/collections/summer?filter.price.max=98`);
  }
});

it("starts each part of the filters at the same line, in both directions of a text", async () => {
  const wrong: string[] = [];
  for (const direction of ["ltr", "rtl"]) {
    // Without a space around the page, a part that is too wide makes the page wider.
    theme.layout = usual.layout
      .replace("<html", `<html dir="${direction}"`)
      .replace("</head>", "<style>body { margin: 0; }</style></head>");
    for (const width of [320, 750, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await go("/collections/summer");
      await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
      const filters = page.locator("[data-part=filters]");
      await filters.evaluate((one) => one.setAttribute("open", ""));
      /** The distance of each part from the start of its column, in pixels. */
      const starts = await filters.evaluate((all, isLeft) => {
        const startOf = (one: Element, isText: boolean) => {
          const range = document.createRange();
          range.selectNodeContents(one);
          // The box of a title can have a space before its text.
          const { left, right } = (isText ? range : one).getBoundingClientRect();
          return isLeft ? left : -right;
        };
        const title = startOf(all.querySelector("summary") as Element, false);
        const cards = document.querySelectorAll("[data-part=products] > li");
        return [...all.querySelectorAll("fieldset:not([hidden])")].flatMap((group, at) => {
          const legend = group.querySelector("legend") as Element;
          const names = [...group.querySelectorAll("[type=number]")].map(
            (one) => one.previousElementSibling as Element,
          );
          const parts: [string, number][] = [
            [legend.textContent ?? "", startOf(legend, true)],
            ...names.map((one): [string, number] => [one.textContent ?? "", startOf(one, true)]),
            ...[...group.querySelectorAll("input")].map((one): [string, number] => [
              one.name,
              startOf(one, false),
            ]),
          ];
          // The first column is below "Filters", and each column is above one of the products.
          const card = cards[at] ?? group.querySelector("input");
          const column = at === 0 ? title : startOf(card as Element, false);
          return parts.map(([name, start]) => `${name}: ${Math.round((start - column) * 10) / 10}`);
        });
      }, direction === "ltr");
      expect(starts.length).toBeGreaterThan(8);
      const others = starts.filter((one) => !/: -?0$/.test(one));
      wrong.push(...others.map((one) => `${direction} ${width} ${one}`));
      const isTooWide = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(isTooWide, `${direction} ${width}`).toBe(false);
    }
  }
  expect(wrong).toEqual([]);
});

it("shows no title for a filter without values", async () => {
  // The socks have no color, and the shirts have one.
  await go("/collections/socks");
  await waitForTitles(socks(1));
  await page.getByRole("group", { name: "Marque" }).waitFor();
  expect(await page.locator("legend:visible").allTextContents()).not.toContain("Couleur");
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  expect(await page.locator("legend:visible").allTextContents()).toContain("Couleur");
  // Without a product, the shopper can still change the price.
  await go("/collections/summer?filter.price.min=5000");
  await page.getByRole("status").getByText("Aucun produit").waitFor();
  expect(await page.locator("legend:visible").allTextContents()).toEqual(["Prix"]);
});

it("has space for the focus frame of the theme around each field of a filter", async () => {
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  // A filter with many values scrolls, so it cuts all that is outside of it.
  const spaces = await page.locator("fieldset input").evaluateAll((inputs) =>
    inputs.map((input) => {
      const [own, all] = [input, input.closest("fieldset") as Element].map((one) =>
        one.getBoundingClientRect(),
      ) as [DOMRect, DOMRect];
      return Math.min(own.left - all.left, all.right - own.right, all.bottom - own.bottom);
    }),
  );
  expect(spaces.length).toBeGreaterThan(5);
  // The frame of Dawn needs 5 pixels.
  expect(Math.min(...spaces)).toBeGreaterThanOrEqual(5);
});

it("shows the full focus frame of each value while the list scrolls", async () => {
  await go("/collections/all");
  const tags = page.getByRole("group", { name: "Étiquette" });
  await tags.getByRole("checkbox").first().focus();
  const count = await tags.getByRole("checkbox").count();
  expect(count).toBeGreaterThan(10);
  /** The space above and below the field that has the focus. */
  const readSpace = () =>
    tags.evaluate((list) => {
      const own = document.activeElement?.getBoundingClientRect() as DOMRect;
      const all = list.getBoundingClientRect();
      return Math.min(own.top - all.top, all.bottom - own.bottom);
    });
  // On a Mac, Safari goes to a checkbox only with the Option key.
  const tab = isSafari && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  for (const key of [tab, `Shift+${tab}`]) {
    for (let step = 1; step < count; step++) {
      await page.keyboard.press(key);
      expect(await readSpace(), `${key} ${step}`).toBeGreaterThanOrEqual(5);
    }
  }
  expect(await tags.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
});

it("keeps the space between a picture and its title in a theme that removes it", async () => {
  // The theme Horizon has this rule, and a picture is an empty element.
  const rule = "<style>:first-child:empty + :where(p, h2, h3) { margin-block-start: 0; }</style>";
  theme.layout = usual.layout.replace("</head>", `${rule}</head>`);
  await go("/search?q=linen");
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  const product = page.getByRole("listitem").first();
  const [picture, title] = await Promise.all(
    [product.locator("img"), product.getByRole("heading")].map((one) => one.boundingBox()),
  );
  if (!picture || !title) throw new Error("A part of the product is missing");
  expect(title.y - picture.y - picture.height).toBeCloseTo(8, 0);
});

it("shows a full border and the text size of the theme in each field", async () => {
  // The default border of a browser has two dark and two light sides. Horizon makes the light ones white.
  const rule = "<style>input { border-color: rgb(200, 200, 200); }</style>";
  theme.layout = usual.layout.replace("</head>", `${rule}</head>`);
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  const fields = [page.getByLabel("Minimum"), page.getByLabel("Maximum"), page.getByLabel("Trier")];
  for (const field of fields) {
    const style = await field.evaluate((one) => {
      const { borderStyle, fontSize } = getComputedStyle(one);
      return { borderStyle, fontSize };
    });
    // An iPhone makes the page larger when a field has a text below 16 pixels.
    expect(style, String(field)).toEqual({ borderStyle: "solid", fontSize: "16px" });
  }
});

it("uses the full width in a theme that makes each block as small as its content", async () => {
  // The section of the theme Horizon, with the element that Shopify puts around the block of an app.
  const section = (style: string) =>
    usual.layout.replace(
      "{block}",
      `<div id="section" style="display: flex; ${style}">
         <div class="shopify-block shopify-app-block">{block}</div>
       </div>`,
    );
  const widthOf = async (selector: string) =>
    (await page.locator(selector).boundingBox())?.width ?? 0;
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const style of ["flex-direction: column; align-items: flex-start", "flex-wrap: wrap"]) {
    theme.layout = section(style);
    for (const connection of [usual.connection, undefined]) {
      theme.connection = connection;
      await go("/collections/summer");
      await waitForTitles(connection ? [ATTACK, "Linen shirt", "Linen shirt blue"] : shopify(1));
      expect(await widthOf("primrow-results"), style).toBe(await widthOf("#section"));
    }
  }
});

it("does not make the page wider than the screen in a theme with its own spaces", async () => {
  const widths = () =>
    page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return { scrollWidth, clientWidth };
    });
  for (const space of ["margin: 0 20px", "padding: 0 20px"]) {
    theme.layout = usual.layout
      .replace("</head>", `<style>.shopify-app-block { ${space}; }</style></head>`)
      .replace("{block}", `<div class="shopify-app-block">{block}</div>`);
    await go("/search?q=linen");
    await waitForTitles(["Linen shirt", "Linen shirt blue"]);
    const { scrollWidth, clientWidth } = await widths();
    expect(scrollWidth, space).toBe(clientWidth);
  }

  // Some languages have long names for the sort orders. A theme can also draw its own arrow in a list.
  theme.layout = usual.layout.replace(
    "</head>",
    "<style>select { appearance: none; padding-right: 32px; }</style></head>",
  );
  await page.setViewportSize({ width: 320, height: 700 });
  await go("/search?q=linen");
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  const sort = page.getByLabel("Trier");
  await sort.evaluate((list) => {
    const [first] = (list as HTMLSelectElement).options;
    if (first) first.text = "Preço: do mais alto para o mais baixo, com os produtos novos";
  });
  const { scrollWidth, clientWidth } = await widths();
  expect(scrollWidth).toBe(clientWidth);
  expect(await sort.evaluate((list) => getComputedStyle(list).paddingRight)).toBe("32px");
});

it("keeps the place of a filter that goes away and comes back", async () => {
  const shown = async () =>
    (await page.locator("legend:visible").allTextContents()).map((text) => text.trim());
  const all = ["Couleur", "Disponibilité", "Prix", "Marque", "Étiquette"];
  await go("/collections/all");
  await vi.waitFor(async () => expect(await shown()).toEqual(all), WAIT);
  // Only a sock has this tag, and it has no color.
  const tag = page.getByLabel(/^Tag 11 /);
  await tag.check();
  await vi.waitFor(async () => expect(await shown()).toEqual(all.slice(1)), WAIT);
  await tag.uncheck();
  await vi.waitFor(async () => expect(await shown()).toEqual(all), WAIT);

  // The last value of a filter goes away while it has the focus.
  await go("/collections/all?filter.price.min=50");
  const color = page.getByLabel(/^Rouge /);
  await color.focus();
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("input[name='filter.price.min']");
    if (!input) throw new Error("The price must have a field");
    input.value = "5000";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await vi.waitFor(async () => expect(await shown()).toEqual(["Prix"]), WAIT);
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("FORM");
  await page.getByText("Tout effacer").click();
  await vi.waitFor(async () => expect(await shown()).toEqual(all), WAIT);
});

it("lets the shopper remove a filter that the store does not show", async () => {
  await context.route(`${server.url}/**`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), filters: [] } });
  });
  await go("/collections/summer?filter.option.Color=Red");
  await waitForTitles(["Linen shirt"]);
  await link("Tout effacer").click();
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  expect(await page.getByText("Filtres").isVisible()).toBe(false);
});

it("keeps a number that the shopper writes while the last answer arrives", async () => {
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  await context.route(/price\.min/, async (route) => {
    await pause(500);
    await route.continue().catch(() => {});
  });
  const prices = page.getByRole("group", { name: "Prix" });
  await prices.getByLabel("Minimum").fill("99");
  await prices.getByLabel("Minimum").press("Tab");
  await page.keyboard.type("120");
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  await page.keyboard.type("0");
  await page.keyboard.press("Enter");
  await waitForTitles(["Linen shirt blue"]);
  expect(page.url()).toContain("filter.price.min=99&filter.price.max=1200");
});

it("does not ask for the filters when the merchant hides them", async () => {
  theme.settings = { filters: false };
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  expect(await page.getByRole("group").count()).toBe(0);
  expect(requests[0]).not.toContain("count=");
});

it("goes back while Primrow prepares an answer", async () => {
  await go("/collections/summer");
  const merchant = [ATTACK, "Linen shirt", "Linen shirt blue"];
  await waitForTitles(merchant);
  await context.route(/price_asc/, async (route) => {
    await pause(500);
    await route.continue().catch(() => {});
  });
  await page.getByRole("combobox").selectOption("price_asc");
  expect(page.url()).toContain("price_asc");
  await page.goBack();
  await pause(1000);
  expect(page.url()).toBe(`${shop.url}/collections/summer`);
  await waitForTitles(merchant);
  expect(await page.getByRole("combobox").inputValue()).toBe("");
  expect(await page.locator("[aria-busy]").count()).toBe(0);
  expect(loads).toHaveLength(1);
});

it("lets the shopper go to a product while Primrow does not answer", async () => {
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  await context.route(`${server.url}/**`, () => {});
  await context.route("**/products/*", async (route) => {
    await pause(3000);
    await route.continue();
  });
  await page.getByRole("combobox").selectOption("price_asc");
  await link("Linen shirt").click({ noWaitAfter: true });
  await page.waitForURL(`${shop.url}/products/linen-shirt`);
  expect(loads).toEqual(["/collections/summer", "/products/linen-shirt"]);
});

it("shows the products of Shopify after a click that does not leave the page", async () => {
  // The link gives a file, for example.
  await context.route("**/file", (route) => route.fulfill({ status: 204 }));
  theme.layout = theme.layout.replace("{block}", `<a href="/file">File</a>{block}`);
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  await context.route(`${server.url}/**`, () => {});
  await page.getByRole("combobox").selectOption("price_asc");
  await link("File").click();
  await waitForTitles(shopify(1), { timeout: 15_000 });
  expect(page.url()).toContain("sort=price_asc");
});

it("does not load the page again when a theme removes the block", async () => {
  await go("/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  // The browser sends an event for the text that is not complete.
  await page.getByLabel("Minimum").pressSequentially("15");
  requests = [];
  await page.locator("primrow-results").evaluate((one) => one.remove());
  await pause(300);
  expect(requests).toEqual([]);
  expect(page.url()).toBe(`${shop.url}/collections/summer`);
  await page.reload();
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  await context.route(`${server.url}/**`, () => {});
  await page.getByRole("combobox").selectOption("price_asc");
  loads = [];
  await page.locator("primrow-results").evaluate((one) => one.remove());
  await pause(500);
  expect(loads).toEqual([]);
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
  // The same search, from the page that it shows.
  loads = [];
  await page.evaluate(() => location.assign("/search?q=delivery"));
  await vi.waitFor(() => expect(loads).toEqual(["/search?q=delivery", "/pages/delivery"]), WAIT);
  await page.waitForURL(`${shop.url}/pages/delivery`);
  theme.root = "/fr";
  await go("/fr/search?q=delivery");
  await page.waitForURL(`${shop.url}/fr/pages/delivery`);
  await go("/fr/search?q=home");
  await page.waitForURL(`${shop.url}/fr?from=search`);
  theme.root = "/en-gb";
  await go("/en-gb/search?q=home");
  await page.waitForURL(`${shop.url}/fr?from=search`);
  theme.root = "/fr";
  await go("/fr/collections/summer");
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  expect(await link("Linen shirt").getAttribute("href")).toMatch(/\d\/fr\/products\/linen-shirt$/);
});

it("goes to a different search, also from that search", async () => {
  const linen = ["Linen shirt", "Linen shirt blue"];
  await go("/search?q=linen");
  await waitForTitles(linen);
  await page.evaluate(() => location.assign("/search?q=sale"));
  await vi.waitFor(() => expect(loads).toHaveLength(3), WAIT);
  await waitForTitles(linen);
  expect(page.url()).toBe(`${shop.url}/search?q=linen`);
  // A different script can use the same name.
  const minute = 60_000;
  // An old redirect does not count, also when the clock of the shopper changed.
  const old = [-minute, minute].map((time) => JSON.stringify([["linen", Date.now() + time]]));
  for (const value of ["null", "{}", "[null]", "5", "text", ...old]) {
    await page.evaluate((one) => sessionStorage.setItem("primrow:redirects", one), value);
    loads = [];
    await page.evaluate(() => location.assign("/search?q=sale"));
    await vi.waitFor(() => expect(loads).toHaveLength(2), WAIT);
    await waitForTitles(linen);
  }
});

it("does not go to a page again and again", async () => {
  // A theme can hide the last address from the script.
  theme.layout = theme.layout.replace("<meta", `<meta name="referrer" content="origin"><meta`);
  for (const [words, count, last] of [
    ["loop", 1, "loop"],
    ["loop&sort=price_asc", 1, "loop&sort=price_asc"],
    ["sock", 2, "socks"],
    ["north", 2, "south"],
    ["spring", 3, "winter"],
  ] as const) {
    loads = [];
    await go(`/search?q=${words}`).catch(() => {});
    await vi.waitFor(() => expect(loads.length).toBeGreaterThanOrEqual(count), WAIT);
    await page.locator("[data-state=ready]").waitFor();
    await pause(300);
    expect(loads).toHaveLength(count);
    expect(page.url()).toBe(`${shop.url}/search?q=${last}`);
  }
  // A browser can refuse to keep data.
  await context.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new Error("Refused");
      },
    });
  });
  loads = [];
  await go("/search?q=north");
  await page.locator("[data-state=ready]").waitFor();
  await pause(300);
  expect(loads).toHaveLength(1);
});

it("shows the products of Shopify for a tag, a vendor and a type", async () => {
  // Shopify made this selection of products, and Primrow does not know it.
  for (const path of ["summer/blue", "vendors?q=delivery", "types?q=delivery"]) {
    await go(`/collections/${path}`);
    await waitForTitles(shopify(1));
  }
  expect(requests).toEqual([]);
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

  // A text in the name of a product is not HTML.
  theme.connection = undefined;
  await go("/search?q=scarf");
  await waitForTitles([ATTACK]);
  expect(await page.title()).toBe("Shop");
});

it("shows the next page of Shopify when Primrow stops while the shopper is on the page", async () => {
  const primrow = `${server.url}/**`;
  await go("/collections/socks");
  await waitForTitles(TITLES.slice(3, 27));
  await context.route(primrow, (route) => route.abort());
  await link("Page suivante").click();
  await waitForTitles(shopify(2));
  expect(page.url()).toBe(`${shop.url}/collections/socks?page=2`);
  // The shopper does not wait for Primrow before the page loads.
  requests = [];
  await page.goBack();
  await waitForTitles(shopify(1));
  expect(requests).toHaveLength(1);

  // The link to the content of a page adds the last part.
  await context.unroute(primrow);
  await go("/pages/delivery");
  await go("/collections/socks#main");
  await waitForTitles(socks(1));
  await context.route(primrow, () => {});
  [requests, loads] = [[], []];
  await link("Page suivante").click();
  await waitForTitles(shopify(2), { timeout: 10_000 });
  await pause(500);
  expect(loads).toHaveLength(1);
  expect(requests).toHaveLength(2);
  // The browser does not load the page again for an address with "#", but the script must.
  await page.goBack();
  expect(page.url()).toContain("#main");
  await waitForTitles(shopify(1), { timeout: 10_000 });
});

it("shows the products of Shopify while the operator stops Primrow for the store", async () => {
  const { rows } = await pool.query<{ id: string }>("select id from store");
  const [{ id } = { id: "" }] = rows;
  const command = async (name: "stop" | "start", status: number) => {
    expect((await server.switchStore(name, id)).code).toBe(0);
    const query = new URLSearchParams({ key: connection.key, market: MARKET, locale: "en" });
    await vi.waitFor(
      async () => expect((await fetch(`${server.url}/v1/search?${query}`)).status).toBe(status),
      { timeout: 10_000, interval: 200 },
    );
  };
  withSearch();
  await go("/collections/socks");
  await waitForTitles(socks(1));
  try {
    await command("stop", 503);
    // The shopper has the page from before the stop.
    await link("Page suivante").click();
    await waitForTitles(shopify(2));
    await go("/search?q=linen");
    await waitForTitles(FROM_SHOPIFY.slice(1));
    const refused = page.waitForResponse(/autocomplete/);
    await field().fill("linen");
    expect((await refused).status()).toBe(503);
    await waitForOptions([]);
    await field().press("Enter");
    await page.waitForURL(`${shop.url}/search?q=linen&type=product`);
  } finally {
    await command("start", 200);
  }
  await go("/collections/socks");
  await waitForTitles(socks(1));
}, 60_000);

it("loads the page one time when the script is late and Primrow does not answer", async () => {
  await context.route(`${server.url}/**`, () => {});
  await context.route("**/assets/primrow-results.js", async (route) => {
    await pause(1500);
    await route.continue();
  });
  const end = page.waitForEvent("requestfailed", (one) => one.url().startsWith(server.url));
  await go("/collections/socks");
  await waitForTitles(shopify(1));
  await end;
  await pause(500);
  await waitForTitles(shopify(1));
  expect(loads).toHaveLength(1);

  // The answer comes when the shopper sees the products of Shopify. They must not change then.
  await context.unroute(`${server.url}/**`);
  await context.route(`${server.url}/**`, async (route) => {
    await pause(1400);
    await route.continue();
  });
  const answer = page.waitForEvent("requestfinished", (one) => one.url().startsWith(server.url));
  await go("/collections/socks");
  await answer;
  await pause(300);
  await waitForTitles(shopify(1));
  expect(loads).toHaveLength(2);
});

it("operates without JavaScript", async () => {
  await context.close();
  await open({ javaScriptEnabled: false });
  await go("/collections/socks");
  await waitForTitles(shopify(1));
  await link("Page suivante").click();
  await waitForTitles(shopify(2));
});

it("lets a developer replace the card and the full list", async () => {
  const { layout } = theme;
  const merchant = [ATTACK, "Linen shirt", "Linen shirt blue"];
  theme.layout = layout.replace(
    "{block}",
    `<script>addEventListener("primrow:results", (event) => {
        document.title = event.detail.total + " products";
      });</script>
      <template id="primrow-card"><li><h4 data-field="title"></h4><b>Own</b></li></template>{block}`,
  );
  await go("/collections/summer");
  await waitForTitles(merchant);
  expect(await page.getByText("Own", { exact: true }).count()).toBe(3);
  expect(await page.title()).toBe("3 products");
  // This element is not a template.
  theme.layout = layout.replace("{block}", `<div id="primrow-card"></div>{block}`);
  await go("/collections/summer");
  await waitForTitles(merchant);
  requests = [];

  theme.layout = layout.replace(
    "{block}",
    `<script>customElements.define("primrow-results", class extends HTMLElement {
        connectedCallback() { this.replaceChildren("Own list of " + this.dataset.collection); }
      });</script>{block}`,
  );
  await go("/collections/summer");
  await page.getByText(`Own list of ${collection(SUMMER)}`).waitFor();
  expect(requests).toEqual([]);
});

/** A theme with a search field on each page, in a menu that cuts its content. */
const withSearch = () => {
  theme.layout = usual.layout.replace(
    "<main>",
    `<div style="overflow: hidden; height: 3em">
      <form action="${theme.root.replace(/\/$/, "")}/search">
        <input type="search" name="q" aria-label="Recherche">
        <input type="hidden" name="type" value="product">
      </form>
    </div>{embed}<main>`,
  );
};
const field = () => page.locator("input[name=q]");
const options = () => page.getByRole("listbox", { name: "Suggestions" }).getByRole("option");
const waitForOptions = (expected: string[]) =>
  vi.waitFor(async () => {
    const all = await options().allInnerTexts();
    expect(all.map((one) => one.replace(/\s+/g, " ").trim())).toEqual(expected);
  }, WAIT);
const LINEN = ["Linen shirt 1 234,50 €", "Linen shirt blue 99,00 € 120,00 € Épuisé"];
const SHOW_ALL = "Afficher tous les résultats";

it("suggests products while the shopper writes", async () => {
  withSearch();
  await go("/collections/socks");
  await field().pressSequentially("lin", { delay: 20 });
  await waitForOptions([...LINEN, SHOW_ALL]);
  expect(await field().getAttribute("role")).toBe("combobox");
  expect(await field().getAttribute("aria-expanded")).toBe("true");
  // One request for the products of the page. A fast person does not send one for each letter.
  expect(requests.filter((one) => one.includes("/autocomplete")).length).toBeLessThan(3);

  // The keyboard moves in the list, and the text of the shopper stays.
  await field().press("ArrowDown");
  await field().press("ArrowDown");
  const active = page.getByRole("listbox").getByRole("option", { selected: true });
  expect(await active.count()).toBe(1);
  expect(await active.innerText()).toContain("Linen shirt blue");
  expect(await field().getAttribute("aria-activedescendant")).toBe(await active.getAttribute("id"));
  expect(await field().inputValue()).toBe("lin");
  await field().press("ArrowUp");
  await field().press("ArrowUp");
  // This place is the field, and the last suggestion is before it.
  expect(await active.count()).toBe(0);
  await field().press("ArrowUp");
  expect(await active.innerText()).toContain(SHOW_ALL);
  // The key can also select a word of a Japanese text.
  await field().dispatchEvent("keydown", { key: "ArrowUp", isComposing: true });
  expect(await active.innerText()).toContain(SHOW_ALL);
  const status = page.locator(".primrow-suggestions [role=status]");
  expect(await status.textContent()).toBe("Suggestions : 2");
  // The theme gets a key only when the list did not use it. The theme can have its own suggestions, and
  // its menu closes with "Escape".
  await field().evaluate((one) => {
    for (const type of ["keydown", "keyup"]) {
      one.closest("div")?.addEventListener(type, (event) => {
        document.title += ` ${type}-${(event as KeyboardEvent).key}`;
      });
    }
  });
  await field().press("ArrowUp");
  await field().press("ArrowDown");
  await field().press("Escape");
  await waitForOptions([]);
  expect(await status.textContent()).toBe("");
  expect(await field().getAttribute("aria-activedescendant")).toBe(null);
  expect(await page.title()).toBe("Shop");
  expect(await field().getAttribute("aria-expanded")).toBe("false");
  expect(await field().inputValue()).toBe("lin");
  await field().press("ArrowDown");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().press("Escape");
  await field().press("Escape");
  expect(await page.title()).toBe("Shop keydown-Escape keyup-Escape");
  await field().fill("lin");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await page.evaluate(() => (document.title = "Shop"));
  await field().press("ArrowDown");
  // The browser must stay on the page, so that the test sees the key.
  await context.route("**/products/*", (route) => route.fulfill({ status: 204 }));
  const product = page.waitForRequest(`${shop.url}/products/linen-shirt`);
  await field().press("Enter");
  await product;
  // Not `page.title()`: while the browser waits for a new page, Playwright gives the title "Loading …".
  expect(await page.evaluate(() => document.title)).toBe("Shop");
});

it("suggests products in a dialog, and before a theme that also uses the keys", async () => {
  withSearch();
  // The theme Horizon has such a dialog. The browser then ignores all that is not in the dialog.
  theme.layout = theme.layout
    .replace(/<div style[^>]*>/, "<dialog>")
    .replace("</div>{embed}", "</dialog><button>Recherche</button>{embed}")
    .replace(
      "</head>",
      `<script>
        const keys = [];
        for (const type of ["keydown", "keyup"]) {
          document.addEventListener(type, ({ key }) => {
            keys.push(type + "-" + key);
            if (key === "Escape") document.querySelector("dialog input").value = "";
          }, { capture: true });
        }
        addEventListener("click", ({ target }) => {
          if (target.matches("button")) document.querySelector("dialog").showModal();
        });
      </script></head>`,
    );
  await go("/collections/socks");
  const open = () => page.getByRole("button", { name: "Recherche" }).click();
  await open();
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().press("ArrowDown");
  await field().press("Escape");
  await waitForOptions([]);
  expect(await field().inputValue()).toBe("linen");
  // The shopper closed the list, so the key opens it again and is not for the theme.
  await field().press("ArrowDown");
  await waitForOptions([...LINEN, SHOW_ALL]);
  // Two keys at the same time.
  await page.keyboard.down("ArrowDown");
  await page.keyboard.down("ArrowUp");
  await page.keyboard.up("ArrowDown");
  await page.keyboard.up("ArrowUp");
  expect(await page.evaluate("keys")).toEqual([]);
  // Without a list, the theme can use the key for its own suggestions.
  await field().fill("qqqqqqqq");
  await waitForOptions([]);
  await pause(300);
  await field().press("ArrowDown");
  expect(await page.evaluate("keys")).toEqual(["keydown-ArrowDown", "keyup-ArrowDown"]);
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await options().nth(1).click();
  await page.waitForURL(`${shop.url}/products/linen-shirt-blue`);

  // The same list is also for a field that is not in the dialog.
  theme.layout = theme.layout.replace("<main>", `<form id="b" action="/search"></form><main>`);
  theme.layout = theme.layout.replace(
    "<main>",
    `<input form="b" name="q" aria-label="Page"><main>`,
  );
  await go("/collections/socks");
  await open();
  await page.locator("dialog input[name=q]").fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await page.locator("dialog").evaluate((one) => (one as HTMLDialogElement).close());
  await page.locator("input[form=b]").fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await options().first().click();
  await page.waitForURL(`${shop.url}/products/linen-shirt`);
});

it("takes the place of the suggestions of Dawn and Horizon only while it has some", async () => {
  // Horizon has no setting that turns its suggestions off.
  const lists = {
    Dawn: `<div class="predictive-search" data-predictive-search>Thème</div>`,
    Horizon: `<div class="predictive-search-form__content-wrapper">Thème</div>`,
  };
  for (const [name, list] of Object.entries(lists)) {
    withSearch();
    theme.layout = theme.layout
      .replace("height: 3em", "")
      .replace("</form>", `${list}</form>`)
      .replace(
        "</head>",
        `<style>form .predictive-search { display: block; }</style>
      <script>
        // Horizon selects a product of its list with "Tab", and opens its only product with "Enter".
        addEventListener("keydown", (event) => {
          if (event.key !== "Tab" && event.key !== "Enter") return;
          event.preventDefault();
          document.title += " " + event.key;
        });
      </script></head>`,
      );
    const own = page.getByText("Thème");
    await go("/collections/socks");
    expect(await own.isVisible(), name).toBe(true);
    await field().fill("linen");
    await waitForOptions([...LINEN, SHOW_ALL]);
    expect(await own.isVisible(), name).toBe(false);

    // The shopper cannot see the list of the theme, so a key must not use it.
    await field().press("Tab");
    await waitForOptions([]);
    expect(await own.isVisible(), name).toBe(true);
    await field().fill("qqqqqqqq");
    await pause(300);
    expect(await own.isVisible(), name).toBe(true);

    await field().fill("linen");
    await waitForOptions([...LINEN, SHOW_ALL]);
    await field().press("Enter");
    await page.waitForURL(`${shop.url}/search?q=linen&type=product`);
  }
});

it("never hides the search field, also when a theme gives it the name of its list", async () => {
  // The theme Kalles has the attribute of Dawn around its form. A different theme can also have its class.
  for (const at of [/<div style[^>]*>/, /<form /]) {
    withSearch();
    theme.layout = theme.layout.replace(at, (tag) =>
      tag.replace(/^<\w+/, '$& class="predictive-search" data-predictive-search'),
    );
    await go("/collections/socks");
    await field().pressSequentially("linen", { delay: 150 });
    await waitForOptions([...LINEN, SHOW_ALL]);
    expect(await field().inputValue(), String(at)).toBe("linen");
  }
});

it("starts a search with each Enter that is not a part of a word", async () => {
  withSearch();
  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  // Safari ends a Japanese word before it sends this key, and only the old code 229 tells it.
  await field().evaluate((one) => {
    const init = { key: "Enter", keyCode: 229, bubbles: true, cancelable: true };
    one.dispatchEvent(new KeyboardEvent("keydown", init));
  });
  await pause(500);
  expect(new URL(page.url()).pathname).toBe("/collections/socks");
  expect(await options().count()).toBe(3);

  for (const key of ["Enter", "Control+Enter", "Meta+Enter", "Shift+Enter"]) {
    await go("/collections/socks");
    await page.evaluate(() => {
      // Horizon opens the only product of its list, which the shopper does not see.
      addEventListener("keydown", ({ key }) => {
        if (key === "Enter") location.assign("/products/hidden");
      });
    });
    await field().fill("linen");
    await waitForOptions([...LINEN, SHOW_ALL]);
    await field().press(key);
    await page.waitForURL(`${shop.url}/search?q=linen&type=product`);
  }
});

it("uses a key one time, and a text that is already there", async () => {
  withSearch();
  theme.layout = theme.layout.replace(`name="q"`, `name="q" value="linen"`);
  theme.layout = theme.layout.replace(`type="search"`, `type="text"`);
  await go("/collections/socks");
  await field().press("ArrowDown");
  await waitForOptions([...LINEN, SHOW_ALL]);
  // The shopper holds the key.
  await page.keyboard.down("Escape");
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await waitForOptions([]);
  // "Escape" before the answer.
  await delay(/autocomplete/, 300);
  await field().fill("line");
  await pause(200);
  await field().press("Escape");
  await pause(500);
  expect(await options().count()).toBe(0);
  await field().press("ArrowDown");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().press("ArrowDown");
  await context.route("**/products/*", (route) => route.fulfill({ status: 204 }));
  loads = [];
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await pause(300);
  expect(loads).toEqual(["/products/linen-shirt"]);

  // One request for a text that a fast person writes.
  requests = [];
  await field().evaluate(async (one: HTMLInputElement) => {
    for (const text of ["s", "so", "soc", "sock"]) {
      one.value = text;
      one.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });
  await vi.waitFor(async () => expect(await options().count()).toBe(7), WAIT);
  expect(requests).toHaveLength(1);
  // The browser can keep the page, and show it again with "back".
  await page.evaluate(() => dispatchEvent(new Event("pagehide")));
  expect(await options().count()).toBe(0);
});

it("leaves a key with a modifier to the browser, but opens a product in a new tab", async () => {
  withSearch();
  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().press("ArrowDown");
  const active = page.getByRole("listbox").getByRole("option", { selected: true });
  await page.evaluate(() => {
    const keep = ({ key, defaultPrevented }: KeyboardEvent) => {
      if (key === "ArrowUp") document.title += ` ${defaultPrevented}`;
    };
    addEventListener("keydown", keep, { capture: true });
  });
  // These keys move the cursor or select the text of the field.
  for (const key of ["Shift", "Alt", "Control", "Meta"]) await field().press(`${key}+ArrowUp`);
  expect(await page.title()).toBe("Shop false false false false");
  expect(await active.innerText()).toContain("Linen shirt");

  // The shopper holds the key, and the theme does not get it.
  await field().evaluate((one) => {
    for (const type of ["keydown", "keyup"]) {
      one.addEventListener(type, (event) => {
        if ((event as KeyboardEvent).key === "Enter") document.title = `theme ${type}`;
      });
    }
  });
  const tabs: Page[] = [];
  context.on("page", (tab) => tabs.push(tab));
  await page.keyboard.down("ControlOrMeta");
  for (let i = 0; i < 3; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.up("ControlOrMeta");
  await vi.waitFor(() => expect(tabs[0]?.url()).toBe(`${shop.url}/products/linen-shirt`), WAIT);
  await pause(300);
  expect(tabs).toHaveLength(1);
  expect(page.url()).toBe(`${shop.url}/collections/socks`);
  expect(await page.title()).not.toContain("theme");

  // The results have no address of a tab, so the usual search shows them.
  await field().press("ArrowUp");
  await field().press("ArrowUp");
  expect(await active.innerText()).toContain(SHOW_ALL);
  await field().press("ControlOrMeta+Enter");
  await page.waitForURL(`${shop.url}/search?q=linen&type=product`);

  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().press("ArrowDown");
  await field().press("Shift+Enter");
  await page.waitForURL(`${shop.url}/products/linen-shirt`);
});

/**
 * Holds the next answer with suggestions. The result lets it go, and waits until the page has it. With
 * a fixed delay, a slow computer gets the answer before the test presses the button.
 */
async function holdList(end: "continue" | "abort" = "continue") {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await context.route(
    /autocomplete/,
    async (route) => {
      await released;
      await route[end]();
    },
    { times: 1 },
  );
  const isList = (request: Request) => request.url().includes("autocomplete");
  return async () => {
    const isEnded =
      end === "abort"
        ? page.waitForEvent("requestfailed", isList)
        : page.waitForEvent("requestfinished", isList);
    release();
    await isEnded;
    await pause(300);
  };
}

it("keeps a click while a new list arrives", async () => {
  withSearch();
  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  let answer = await holdList();
  await field().fill("sock");
  await options().nth(1).hover();
  await page.mouse.down();
  await answer();
  await page.mouse.up();
  await page.waitForURL(`${shop.url}/products/linen-shirt-blue`);

  // Also when Primrow does not answer.
  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  answer = await holdList("abort");
  await field().fill("sock");
  await options().nth(1).hover();
  await page.mouse.down();
  await answer();
  await page.mouse.up();
  await page.waitForURL(`${shop.url}/products/linen-shirt-blue`);

  // Without a click on a product, the new list comes after the mouse button.
  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  answer = await holdList();
  await field().fill("sock");
  await options().nth(1).hover();
  await page.mouse.down();
  await answer();
  expect(await options().count()).toBe(LINEN.length + 1);
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await vi.waitFor(async () => expect(await options().count()).toBe(7), WAIT);
});

/** Shows a list of suggestions, and holds the next one. Gives the place of the second suggestion. */
async function openSlowList() {
  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  const answer = await holdList();
  const place = await options().nth(1).boundingBox();
  if (!place) throw new Error("The suggestion must have a place");
  return { x: place.x + 60, y: place.y + place.height / 2, answer };
}
const hasSocks = () =>
  vi.waitFor(async () => expect(await options().count()).toBe(7), { timeout: 2000 });

it("keeps a second click that comes immediately after a press", async () => {
  withSearch();
  await page.clock.install();
  const { x, y, answer } = await openSlowList();
  await field().fill("sock");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await answer();
  // The time of the page stops, so a slow computer does not change the time between the presses.
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.mouse.move(1, 1);
  await page.mouse.up();
  // On a phone, the click can come some time after the end of the press.
  await page.clock.runFor(200);
  expect(await options().count()).toBe(LINEN.length + 1);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.clock.runFor(1000);
  expect(await options().count()).toBe(LINEN.length + 1);
  await page.mouse.up();
  await page.waitForURL(`${shop.url}/products/linen-shirt-blue`);
});

it("shows the new list after a press that is not a click", async () => {
  withSearch();
  // The menu of the browser can hide the end of the press from the page.
  let place = await openSlowList();
  await field().fill("sock");
  await page.mouse.move(place.x, place.y);
  await page.mouse.down({ button: "right" });
  await place.answer();
  await hasSocks();
  await page.mouse.up({ button: "right" });

  // A new text is newer than each press.
  place = await openSlowList();
  await page.mouse.move(place.x, place.y);
  await page.mouse.down();
  await field().fill("sock");
  await place.answer();
  await hasSocks();
  await page.mouse.up();

  // The shopper closes the list during the press.
  place = await openSlowList();
  await field().fill("sock");
  await page.mouse.move(place.x, place.y);
  await page.mouse.down();
  await place.answer();
  await field().press("Escape");
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await pause(600);
  expect(await options().count()).toBe(0);
});

it("opens the product that the shopper taps while a new list comes", async () => {
  await context.close();
  await open({ hasTouch: true });
  withSearch();
  const { x, y } = await openSlowList();
  await field().fill("sock");
  await page.touchscreen.tap(x, y);
  await page.waitForURL(`${shop.url}/products/linen-shirt-blue`);
});

// Only Chrome lets a test hold a finger on the page.
it.skipIf(isSafari)("shows the new list after a finger moves it", async () => {
  await context.close();
  await open({ hasTouch: true });
  withSearch();
  const touch = await context.newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", y = 0) =>
    touch.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: place.x, y }],
    });
  let place = await openSlowList();
  await field().fill("sock");
  await send("touchStart", place.y);
  for (let i = 1; i <= 6; i++) await send("touchMove", place.y - 10 * i);
  await place.answer();
  await hasSocks();
  await send("touchEnd");

  // A tap opens the product that the shopper saw.
  place = await openSlowList();
  await field().fill("sock");
  await send("touchStart", place.y);
  await place.answer();
  await send("touchEnd");
  await page.waitForURL(`${shop.url}/products/linen-shirt-blue`);
});

it("operates after the theme removes a part of it", async () => {
  withSearch();
  theme.layout = theme.layout
    .replace(/<div style[^>]*>/, "<dialog open>")
    .replace("</div>{embed}", "</dialog>{embed}");
  await go("/collections/socks");
  const box = page.locator(".primrow-suggestions");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().press("ArrowDown");
  // The theme draws its dialog again. The list that nobody sees must not get the key.
  await box.evaluate((one) => one.remove());
  await field().press("Enter");
  await page.waitForURL(`${shop.url}/search?q=linen&type=product`);

  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await box.evaluate((one) => one.remove());
  await field().press("ArrowDown");
  await waitForOptions([...LINEN, SHOW_ALL]);

  // The theme editor removes the full block, and adds it again.
  await page.evaluate(() => {
    const block = document.querySelector("primrow-suggestions") as HTMLElement;
    block.remove();
    addEventListener("add-block", () => document.body.append(block));
  });
  expect(await box.count()).toBe(0);
  expect(await field().getAttribute("aria-expanded")).toBe("false");
  requests = [];
  await field().fill("line");
  await field().press("ArrowDown");
  await pause(300);
  expect(requests).toEqual([]);
  await page.evaluate(() => dispatchEvent(new Event("add-block")));
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
});

it("keeps the list at the field, and on the screen", async () => {
  await context.close();
  await open({ viewport: { width: 800, height: 400 } });
  withSearch();
  theme.layout = theme.layout.replace("<main>", `<div style="height: 1000px"></div><main>`);
  await go("/collections/socks");
  await field().fill("sock");
  await vi.waitFor(async () => expect(await options().count()).toBe(7), WAIT);
  const box = async (one: Locator) => {
    const { x, y, width, height } = (await one.boundingBox()) ?? {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    };
    return { top: y, bottom: y + height, right: x + width };
  };
  const list = page.getByRole("listbox");
  // A small screen has little space below the field, but less above it.
  await page.setViewportSize({ width: 300, height: 260 });
  await vi.waitFor(async () => expect((await box(list)).right).toBeLessThanOrEqual(300), WAIT);
  expect(Math.abs((await box(list)).top - (await box(field())).bottom)).toBeLessThan(2);
  await page.setViewportSize({ width: 800, height: 400 });
  // The last suggestion moves into the view of a list that is too long for the screen.
  await field().press("ArrowUp");
  expect((await box(options().last())).bottom).toBeLessThanOrEqual((await box(list)).bottom);
  expect((await box(list)).bottom).toBeLessThanOrEqual(400);
  await page.evaluate(() => scrollBy(0, 40));
  await vi.waitFor(
    async () =>
      expect(Math.abs((await box(list)).top - (await box(field())).bottom)).toBeLessThan(2),
    WAIT,
  );

  // A field at the end of the screen has its list above it.
  theme.layout = theme.layout.replace("<h1>", `<div style="height: 330px"></div><h1>`);
  theme.layout = theme.layout.replace("<h1>Products</h1>", "");
  await go("/collections/socks");
  await field().fill("sock");
  await vi.waitFor(async () => expect(await options().count()).toBe(7), WAIT);
  const [above, below] = [await box(list), await box(field())];
  expect(Math.abs(above.bottom - below.top)).toBeLessThan(2);
  expect(above.top).toBeGreaterThanOrEqual(0);
});

it("suggests as many products as the merchant selected", async () => {
  withSearch();
  await go("/collections/socks");
  await field().fill("sock");
  await vi.waitFor(async () => expect(await options().count()).toBe(6 + 1), WAIT);
  theme.settings = { limit: 3 };
  await go("/collections/socks");
  await field().fill("sock");
  await vi.waitFor(async () => expect(await options().count()).toBe(3 + 1), WAIT);
  // The connection is data, and not HTML.
  const key = `"><b title='`;
  theme.connection = { ...connection, key };
  await go("/collections/socks");
  expect(await page.locator("primrow-suggestions").getAttribute("data-key")).toBe(key);
});

it("shows each suggestion on the page with all results", async () => {
  withSearch();
  await go("/collections/socks");
  await field().fill("lin");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await options().last().click();
  await page.waitForURL(`${shop.url}/search?q=lin&type=product`);
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
});

it("goes to all results, or to a product, with the mouse", async () => {
  withSearch();
  await go("/collections/socks");
  await field().fill("linen");
  await options().last().click();
  await page.waitForURL(`${shop.url}/search?q=linen&type=product`);
  await waitForTitles(["Linen shirt", "Linen shirt blue"]);
  theme.root = "/fr";
  withSearch();
  await go("/fr/collections/socks");
  await field().fill("linen");
  // The full place of a suggestion is a link, also for a new tab.
  const place = await options().nth(1).boundingBox();
  if (!place) throw new Error("The suggestion must have a place");
  const position = { x: place.width - 5, y: 5 };
  const tab = context.waitForEvent("page", WAIT);
  await options()
    .nth(1)
    .click({ position, modifiers: ["ControlOrMeta"] });
  await (await tab).waitForURL(`${shop.url}/fr/products/linen-shirt-blue`);
  expect(page.url()).toBe(`${shop.url}/fr/collections/socks`);
  await options().nth(1).click();
  await page.waitForURL(`${shop.url}/fr/products/linen-shirt-blue`);
});

it("keeps the search field usable without suggestions", async () => {
  withSearch();
  await go("/collections/socks");
  // The usual search, when no suggestion is active.
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().press("Enter");
  await page.waitForURL(`${shop.url}/search?q=linen&type=product`);

  await go("/collections/socks");
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  // No products, no text, and a click on a different place.
  await field().fill("qqqqqqqq");
  await waitForOptions([]);
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().fill(" ");
  await waitForOptions([]);
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await page.getByRole("heading", { name: "Products" }).click();
  await waitForOptions([]);

  // An old answer that comes after a newer text.
  await context.route(/autocomplete.*q=linen/, async (route) => {
    await pause(600);
    await route.continue().catch(() => {});
  });
  await field().fill("linen");
  await pause(200);
  await field().fill("scarf");
  await waitForOptions([`${ATTACK} 98,00 €`, SHOW_ALL]);
  await pause(600);
  expect(await options().count()).toBe(2);
  expect(await page.title()).toBe("Shop");

  // A new text, or a new list, has no active suggestion. The key then starts the search.
  await field().press("ArrowDown");
  await field().press("s");
  await field().press("Enter");
  await page.waitForURL(`${shop.url}/search?q=scarfs&type=product`);
  await go("/collections/socks");
  await field().fill("scarf");
  await waitForOptions([`${ATTACK} 98,00 €`, SHOW_ALL]);
  await field().fill("linen");
  await field().press("ArrowDown");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await field().press("Enter");
  await page.waitForURL(`${shop.url}/search?q=linen&type=product`);
  await go("/collections/socks");

  // Primrow does not answer, and the list has the products of the last text.
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  await context.route(/autocomplete/, (route) => route.abort());
  await field().fill("scarf");
  await waitForOptions([]);
  await field().press("Enter");
  await page.waitForURL(`${shop.url}/search?q=scarf&type=product`);
  // The request of this page must not count for the next one.
  await waitForTitles([ATTACK]);
  theme.connection = undefined;
  [requests] = [[]];
  await go("/collections/socks");
  await field().fill("linen");
  await pause(500);
  expect(requests).toEqual([]);
  expect(await page.locator("primrow-suggestions").count()).toBe(0);
});

it("shows the suggestions in front of a small menu, also on a phone", async () => {
  await context.close();
  await open({ viewport: { width: 360, height: 740 }, hasTouch: true });
  withSearch();
  await go("/collections/socks");
  await field().tap();
  await field().fill("linen");
  await waitForOptions([...LINEN, SHOW_ALL]);
  const list = await page.getByRole("listbox").boundingBox();
  const input = await field().boundingBox();
  if (!list || !input) throw new Error("The list and the field must have a place");
  expect(list.x).toBeGreaterThanOrEqual(0);
  expect(list.x + list.width).toBeLessThanOrEqual(360);
  expect(list.width).toBeGreaterThan(280);
  expect(Math.abs(list.y - input.y - input.height)).toBeLessThan(12);
  expect(list.height).toBeGreaterThan(150);
  // A tap on a result operates in front of the theme.
  await options().first().tap();
  await page.waitForURL(`${shop.url}/products/linen-shirt`);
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
  // The card has the design of the theme, and two products are side by side.
  const card = page.getByRole("listitem").first();
  expect((await card.boundingBox())?.width).toBeGreaterThan(140);
  const color = (one: Element) => getComputedStyle(one).color;
  expect(await card.getByRole("link").evaluate(color)).toBe("rgb(50, 50, 50)");
  // The shopper sees that the filters open.
  const marker = await page.locator("summary").evaluate((one) => getComputedStyle(one).listStyle);
  expect(marker).toContain("disclosure-closed");
  // A long name must not make the page wider, also with large text.
  await page
    .locator("legend")
    .first()
    .evaluate((one) => {
      one.textContent = "Couleurprincipaledutissu".repeat(3);
    });
  await page.addStyleTag({ content: "body { font-size: 32px !important; }" });
  await page.locator("details").evaluate((one) => one.setAttribute("open", ""));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  const clear = page.locator("[data-part=filters] a");
  expect(await clear.evaluate(color)).toBe("rgb(50, 50, 50)");
  await page.reload();
  await waitForTitles([ATTACK, "Linen shirt", "Linen shirt blue"]);
  // The filters must not hide the products.
  expect(await page.getByLabel("Rouge (1)").isVisible()).toBe(false);
  await page.getByText("Filtres", { exact: true }).tap();
  await page.getByLabel("Rouge (1)").tap();
  await waitForTitles(["Linen shirt"]);
  expect(await page.getByLabel("Rouge (1)").isVisible()).toBe(true);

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
