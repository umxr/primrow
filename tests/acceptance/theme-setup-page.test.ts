// UMA-312: the merchant sees if the theme has its connection, and gets to the correct place of the
// theme editor.
import { randomBytes } from "node:crypto";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { driver as shopifyDriver } from "../../packages/shopify/src/acceptance-driver.ts";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const WAIT = { timeout: 30_000, interval: 500 };
const SUMMARY = "Primrow in your Shopify theme";

let database: TestDatabase;
let shopify: FalseShopify;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
/** Has the same stores, but no `PUBLIC_URL`. */
let withoutAddress: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  browser = await startBrowser();
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  [shopify, pages] = await Promise.all([startFalseShopify(), buildPages()]);
  const settings = {
    TRUSTED_PROXIES: "1",
    ADMIN_DIR: pages.folder,
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  const start = async (more: Record<string, string>) => {
    const all = { ...settings, ...more };
    const one = await createPrimrowServer(database.url, shopify.url, engine.url, all);
    await one.start();
    return one;
  };
  server = await start({ PUBLIC_URL: "https://search.example.com" });
  withoutAddress = await start({});
}, 300_000);
afterAll(async () => {
  await Promise.all([browser?.close(), server?.crash(), withoutAddress?.crash()]);
  await Promise.all([shopify?.close(), database?.stop(), pages?.remove()]);
});

let context: BrowserContext;
let page: Page;
let errors: string[];
beforeEach(async () => {
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

const part = () => page.getByRole("group", { name: SUMMARY });
const show = (state: string) => part().getByText(`${SUMMARY}: ${state}`).click();

const newShop = () =>
  installShop(server, shopify, `setup-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: "Linen shirt" }],
    collections: [],
  });
type TestShop = Awaited<ReturnType<typeof newShop>>;

async function connect({ domain, source }: TestShop) {
  await vi.waitFor(async () => {
    // The end of an import moves the next comparison to a later time.
    await shopifyDriver.requestComparison(database.url, domain, "recent");
    expect(source.appMetafields["primrow.connection"]).toBeDefined();
  }, WAIT);
}

it("tells when the theme has its connection", async () => {
  const shop = await newShop();
  await openInShopify(page, server, shop.domain);
  await show("not connected yet");
  await part().getByText("approximately 5 minutes after the import").waitFor();

  // The page asks again, so the merchant does not load it again.
  await connect(shop);
  await part().getByText(`${SUMMARY}: connected`).waitFor({ timeout: 20_000 });
  expect(await part().getByText("approximately 5 minutes").count()).toBe(0);

  // Without its key, the block cannot search. A comparison that `connect` asked for can still run now,
  // and it correctly makes a new key.
  await vi.waitFor(async () => {
    const { keys } = (await (await shop.send("GET", "keys")).json()) as {
      keys: { id: string; name: string }[];
    };
    for (const { id } of keys.filter(({ name }) => name === "Theme")) {
      const path = `/v1/keys/${id}`;
      expect((await server.asMerchant(shop.domain, path, { method: "DELETE" })).status).toBe(204);
    }
    await page.reload();
    await part().getByText(`${SUMMARY}: not connected yet`).waitFor();
  }, WAIT);
});

it("opens the theme editor with each block", async () => {
  const { domain } = await newShop();
  await openInShopify(page, server, domain);
  await show("not connected yet");
  const app = await page.locator('meta[name="shopify-api-key"]').getAttribute("content");
  expect(app).toBeTruthy();
  const editor = `https://${domain}/admin/themes/current/editor`;
  const links = {
    "Add the products to the search page": `${editor}?template=search&addAppBlockId=${app}/results&target=newAppsSection`,
    "Add the products to the collection pages": `${editor}?template=collection&addAppBlockId=${app}/results&target=newAppsSection`,
    "Turn on the search suggestions": `${editor}?context=apps&template=index&activateAppId=${app}/suggestions`,
  };
  for (const [name, address] of Object.entries(links)) {
    const link = part().getByRole("link", { name });
    expect(decodeURIComponent((await link.getAttribute("href")) ?? ""), name).toBe(address);
    // The theme editor cannot open in the frame of the app.
    expect(await link.getAttribute("target"), name).toBe("_blank");
  }
  await part().getByText("each click on the link adds one more block").waitFor();

  // After an uninstall and a new installation, the hidden section is still in the theme.
  await part().getByText("Did this theme have Primrow before?").waitFor();
  const help = part().getByRole("link", { name: "Help: Turn Primrow on again" });
  expect(await help.getAttribute("href")).toMatch(/\/docs\/app\/#turn-primrow-on-again$/);
});

it("tells what the merchant must do when the server cannot connect the theme", async () => {
  const shop = await newShop();
  await openInShopify(page, withoutAddress, shop.domain);
  await show("problem");
  await part().getByRole("alert").getByText("PUBLIC_URL").waitFor();
  await context.close();

  // The shop has two keys of the test.
  for (let count = 2; count < 50; count++) {
    const body = JSON.stringify({ type: "public", name: `Key ${count}` });
    const made = await server.asMerchant(shop.domain, "/v1/keys", { method: "POST", body });
    expect(made.status).toBe(201);
  }
  context = await browser.newContext();
  page = await context.newPage();
  await openInShopify(page, server, shop.domain);
  await show("problem");
  await part().getByRole("alert").getByText("50 keys").waitFor();
});

it("shows the links also when Shopify does not answer", async () => {
  const { domain } = await newShop();
  const answer = { status: 502, json: { error: "Shopify does not answer" } };
  await page.route("**/shopify/theme", (route) => route.fulfill(answer));
  await openInShopify(page, server, domain);
  await show("not known");
  await part().getByRole("alert").getByText("Shopify does not answer").waitFor();
  await part().getByRole("link", { name: "Turn on the search suggestions" }).waitFor();
});
