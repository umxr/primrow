// UMA-380: each view of the app has a link to its part of the documentation.
import { readFile } from "node:fs/promises";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const HELP = {
  Merchandising: "app/#merchandising",
  "Synonyms and redirects": "app/#synonyms-and-redirects",
  Filters: "app/#filters",
  Reports: "app/#reports",
  History: "app/#history",
  "People and keys": "app/#people-and-keys",
};
const NOT_CONNECTED = "shopify/#use-your-own-app";
const OLD_THEME = "app/#your-theme-is-too-old";
const TURN_ON = "app/#turn-primrow-on-again";

let database: TestDatabase;
let shopify: FalseShopify;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let shop: Shop;

beforeAll(async () => {
  [browser, database, shopify, pages] = await Promise.all([
    startBrowser(),
    startPostgres(),
    startFalseShopify(),
    buildPages(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, undefined, {
    ADMIN_DIR: pages.folder,
  });
  await server.start();
  shop = await installShop(server, shopify, "help.myshopify.com", {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: "Shirt" }],
    collections: [],
  });
}, 300_000);
afterAll(async () => {
  await Promise.all([browser?.close(), server?.crash()]);
  await Promise.all([shopify?.close(), database?.stop(), pages?.remove()]);
});

let context: BrowserContext;
let page: Page;
beforeEach(async () => {
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
});
afterEach(() => context.close());

const addressOf = async (name: string) => {
  const link = page.getByRole("link", { name });
  // A link in the frame of the Shopify admin must not replace the app and its unsaved work.
  expect(await link.getAttribute("target")).toBe("_blank");
  return link.getAttribute("href");
};

it("links each view to its part of the documentation", async () => {
  await openInShopify(page, server, shop.domain);
  for (const [view, target] of Object.entries(HELP)) {
    await page.getByRole("button", { name: view, exact: true }).click();
    expect(await addressOf(`Help: ${view}`)).toBe(`https://primrow.com/docs/${target}`);
    // The link of the view that is not open now is away.
    expect(await page.getByRole("link", { name: /^Help/ }).count()).toBe(1);
  }
});

it("links to the documentation when the store is not connected", async () => {
  await page.route("**/shopify/session", (route) =>
    route.fulfill({ status: 401, json: { error: "The token is not valid" } }),
  );
  await openInShopify(page, server, shop.domain);
  await page.getByRole("alert").filter({ hasText: "not connected" }).waitFor();
  expect(await addressOf("Help: Connect a store")).toBe(
    `https://primrow.com/docs/${NOT_CONNECTED}`,
  );
});

it("tells why the theme editor opens without the block, because Shopify does not", async () => {
  await openInShopify(page, server, shop.domain);
  await page.getByText(/^Primrow in your Shopify theme/).click();
  await page.getByText("your theme is probably too old").waitFor();
  expect(await addressOf("Help: Your theme is too old")).toBe(
    `https://primrow.com/docs/${OLD_THEME}`,
  );
  expect(await addressOf("Help: Turn Primrow on again")).toBe(
    `https://primrow.com/docs/${TURN_ON}`,
  );
});

it("links only to parts that the documentation has", async () => {
  for (const target of [...Object.values(HELP), NOT_CONNECTED, OLD_THEME, TURN_ON]) {
    const [name, part] = target.split("/");
    const guide = await readFile(new URL(`../../docs/${name}.md`, import.meta.url), "utf8");
    const parts = [...guide.matchAll(/^##+ (.+)$/gm)].map(([, title = ""]) =>
      title
        .toLowerCase()
        .replace(/[^\w\s-]/g, "")
        .replace(/\s/g, "-"),
    );
    if (part) expect(parts).toContain(part.slice(1));
  }
});
