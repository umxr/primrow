// UMA-315: a merchant starts and stops the count of the cart and the orders on the page of the reports.
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { driver as shopifyDriver } from "../../packages/shopify/src/acceptance-driver.ts";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const WAIT = { timeout: 30_000, interval: 500 };
const VIEWER = "2";
const TITLE = "Cart and orders of your Shopify theme";
const START = "Count the cart and the orders";
const STOP = "Stop the count";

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

/** A shop whose theme has its connection, without the permission for the orders. */
async function newShop() {
  const shop = await installShop(server, shopify, `count-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: "Linen shirt" }],
    collections: [],
  });
  await vi.waitFor(async () => {
    // The end of an import moves the next comparison to a later time.
    await shopifyDriver.requestComparison(database.url, shop.domain, "recent");
    expect(shop.source.appMetafields["primrow.connection"]).toBeDefined();
  }, WAIT);
  return shop;
}
const part = () => page.getByRole("group", { name: TITLE });
const button = (name: string) => part().getByRole("button", { name });
const isState = (state: string) =>
  part()
    .getByRole("heading", { name: `${TITLE}: ${state}` })
    .waitFor();
const isAlert = (text: string) => part().getByRole("alert").filter({ hasText: text }).waitFor();
const openReports = () => page.getByRole("button", { name: "Reports", exact: true }).click();
async function open(
  { domain }: Shop,
  askPermission?: (scopes: string[]) => boolean,
  user?: string,
  on = server,
) {
  await openInShopify(page, on, domain, user, askPermission);
  await openReports();
}

it("asks for the permission, and counts until the person stops it", async () => {
  const shop = await newShop();
  const asked: string[][] = [];
  await open(shop, (scopes) => {
    asked.push(scopes);
    shop.source.canReadEvents = true;
    return true;
  });
  await isState("off");
  // The dialog of Shopify names all data that a pixel can read.
  await part().getByText("IP address").waitFor();
  await button(START).focus();
  await page.keyboard.press("Enter");
  await isState("on");
  expect(asked).toEqual([["write_pixels", "read_customer_events"]]);
  expect(shop.source.pixel?.settings).toBe(shop.source.appMetafields["primrow.connection"]);

  await page.reload();
  await openReports();
  await isState("on");
  await button(STOP).focus();
  await page.keyboard.press("Enter");
  await isState("off");
  expect([shop.source.pixel, shop.source.canReadEvents]).toEqual([undefined, false]);
  // The next Tab key must not start at the top of the page.
  expect(await part().evaluate((node) => node.contains(document.activeElement))).toBe(true);
}, 60_000);

it("changes nothing without the permission", async () => {
  const shop = await newShop();
  const answers = [
    () => false,
    () => {
      throw new Error("E42 of the bridge");
    },
  ];
  await open(shop, () => (answers.shift() as () => boolean)());
  await button(START).click();
  await isAlert("Without this permission, Primrow cannot count the orders");
  await button(START).click();
  await isAlert("Shopify did not ask for the permission");
  expect(await part().getByText("E42").count()).toBe(0);
  await isState("off");
  expect(shop.source.pixelWrites).toBe(0);
}, 60_000);

it("tells when Shopify refuses, and lets the person try again", async () => {
  const shop = await newShop();
  shop.source.refusesPixel = true;
  await open(shop, () => {
    shop.source.canReadEvents = true;
    return true;
  });
  await button(START).click();
  await isAlert("Shopify did not give the necessary data");
  // The next comparison with Shopify starts the count.
  await isState("starts…");
  await part().getByText("in some minutes").waitFor();
  shop.source.refusesPixel = false;
  await button(STOP).click();
  await isState("off");
  expect(await part().getByRole("alert").count()).toBe(0);
  await button(START).click();
  await isState("on");
}, 60_000);

// A button that moves between the press and the release of the mouse gets no click.
it("keeps the button in its place when the numbers above it arrive late", async () => {
  const shop = await newShop();
  const late = ["**/v1/reports/searches?**", "**/v1/usage"];
  for (const [index, path] of late.entries()) {
    await page.route(path, async (route) => {
      await sleep(1000 * (index + 1));
      await route.continue();
    });
  }
  const areRead = Promise.all(late.map((path) => page.waitForResponse(path)));
  await open(shop);
  await button(START).waitFor();
  const place = await button(START).boundingBox();
  await areRead;
  await page.getByText("There are no searches in these days").waitFor();
  await page.getByText("Your store has 1 product").waitFor();
  expect(await button(START).boundingBox()).toEqual(place);
}, 60_000);

it("keeps the reason of a refusal when the server also cannot read the state", async () => {
  const shop = await newShop();
  let isRefused = false;
  await page.route("**/v1/order-tracking", (route) => {
    if (route.request().method() === "DELETE") {
      isRefused = true;
      return route.fulfill({ status: 409, json: { error: "Open the app that you use" } });
    }
    if (isRefused) return route.fulfill({ status: 500, json: { error: "Internal error" } });
    return route.fulfill({ json: { state: "on" } });
  });
  await open(shop);
  await isState("on");
  const isRead = page.waitForResponse((answer) => answer.status() === 500);
  await button(STOP).click();
  await isRead;
  await vi.waitFor(async () => expect(await button(STOP).isEnabled()).toBe(true), WAIT);
  expect(await part().getByRole("alert").allTextContents()).toEqual([
    expect.stringContaining("Open the app that you use"),
  ]);
}, 60_000);

it("shows a viewer the state, but no button", async () => {
  const shop = await newShop();
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const list = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await list.json()) as { people: { id: string; isYou: boolean }[] };
  const { id } = people.find(({ isYou }) => !isYou) ?? {};
  const body = JSON.stringify({ role: "viewer" });
  await server.asMerchant(shop.domain, `/v1/people/${id}`, { method: "PUT", body });
  await open(shop, undefined, VIEWER);
  await isState("off");
  expect(await part().getByRole("button").count()).toBe(0);
}, 60_000);

it("tells a person outside of the Shopify admin where to give the permission", async () => {
  const shop = await newShop();
  // A session of a person who signed in with an email.
  const session = { email: "eda@example.com", stores: [{ id: "1", name: shop.domain }] };
  await page.route("**/auth/session", (route) => route.fulfill({ json: session }));
  await page.route("**/v1/**", (route) => {
    const authorization = `Bearer ${server.idToken(shop.domain)}`;
    return route.continue({ headers: { ...route.request().headers(), authorization } });
  });
  await page.goto(server.url);
  await openReports();
  await isState("off");
  await part().getByText("Open Primrow in the Shopify admin").waitFor();
  expect(await part().getByRole("button").count()).toBe(0);
}, 60_000);

it("shows nothing when the server cannot make a pixel", async () => {
  const shop = await newShop();
  // The list of the first steps reads the same address, and the test waits for the reports.
  await server.asMerchant(shop.domain, "/shopify/first-steps", { method: "DELETE" });
  const isRead = page.waitForResponse("**/v1/order-tracking");
  await open(shop, undefined, undefined, withoutAddress);
  expect((await isRead).status()).toBe(501);
  await page.getByRole("heading", { name: "Reports", exact: true }).waitFor();
  expect(await page.getByText(TITLE).count()).toBe(0);
}, 60_000);
