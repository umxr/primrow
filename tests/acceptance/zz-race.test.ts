// UMA-311: a person gives a collection page of the Shopify theme the order of the rules.
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, listMembers, type TestCollection } from "./shopify-store.ts";

const WAIT = { timeout: 5000 };
/** A change of the rules must be on Shopify after this time. */
const IN_TIME = { timeout: 40_000, interval: 200 };
const VIEWER = "2";
const SUMMER = gid("Collection", 1);
const TURN_ON = "Show this order in your theme";
const TURN_OFF = "Give the old order back";
const products = (...ids: number[]) => ids.map((id) => gid("Product", id));

let database: TestDatabase;
let shopify: FalseShopify;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  browser = await startBrowser();
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  [shopify, pages] = await Promise.all([startFalseShopify(), buildPages()]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
    ADMIN_DIR: pages.folder,
  });
  await server.start();
}, 300_000);
afterAll(async () => {
  await Promise.all([browser?.close(), server?.crash()]);
  await Promise.all([shopify?.close(), database?.stop(), pages?.remove()]);
});

let context: BrowserContext;
let page: Page;
let errors: string[];
beforeEach(async () => {
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

const part = () => page.getByRole("group", { name: "Order in your Shopify theme" });
const button = (name: string) => part().getByRole("button", { name });
/** The state is always visible. The text and the buttons are visible after a click on it. */
const show = (state: string) =>
  part().getByText(`Order in your Shopify theme: ${state}`).click(IN_TIME);
/** The text of the page after "Publish". */
const published = (time: string) =>
  page.getByText(`Published. Shoppers see a change ${time}`, { exact: true }).waitFor();
/** When shoppers get a change of the rules. */
const IN_THE_LIST = "after 10 seconds at most.";
const IN_THE_THEME = `${IN_THE_LIST} A collection with its order in your theme usually needs less than a minute.`;
const NOT_IN_THE_THEME = `${IN_THE_LIST} Primrow cannot write the order of a collection to your theme now, so this collection does not change there until the problem is gone.`;
const told = (role: "alert" | "status", text: string) =>
  part().getByRole(role).filter({ hasText: text }).waitFor({ timeout: IN_TIME.timeout });

/** A shop whose rule pins product 3. The app has no permission to change collections. */
async function newShop() {
  const shop = await installShop(server, shopify, `theme-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: `Lamp ${id}` })),
    collections: [
      { id: 1, title: "Summer", productIds: [1, 2, 3] },
      { id: 2, title: "Winter", productIds: [1, 2] },
    ],
  });
  const { source, domain } = shop;
  const path = `collections/${encodeURIComponent(SUMMER)}/products`;
  await vi.waitFor(async () => expect((await shop.get(path)).total).toBe(3), IN_TIME);
  const rules = [{ collections: [SUMMER], pin: products(3) }];
  const saved = await shop.send("PUT", "rules/draft", { rules });
  const { version } = (await saved.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  /** Shopify tells the server only with a webhook. */
  async function permit(canWrite: boolean) {
    source.canWrite = canWrite;
    const current = canWrite ? ["read_products", "write_products"] : ["read_products"];
    await server.sendWebhook(domain, "app/scopes_update", { current });
  }
  await permit(false);
  return {
    ...shop,
    permit,
    /** What the collection page of the theme shows. */
    shown() {
      const found = source.store.collections[0] as TestCollection;
      return listMembers(source.store, found).map(({ id }) => gid("Product", id));
    },
    async open(askPermission?: (scopes: string[]) => boolean, user?: string) {
      await openInShopify(page, server, domain, user, askPermission);
      await page.getByRole("button", { name: /^Summer/ }).click();
      await part().waitFor();
    },
  };
}

it("asks for the permission, and gives the theme the order until the person turns it off", async () => {
  const shop = await newShop();
  const asked: string[][] = [];
  await shop.open((scopes) => {
    asked.push(scopes);
    // The webhook of Shopify can come much later, so the page must operate without it.
    shop.source.canWrite = true;
    return true;
  });
  await part().getByText("Order in your Shopify theme: off").waitFor();
  await part().locator("summary").focus();
  await page.keyboard.press("Enter");
  await part().getByText("hidden products").waitFor();
  await part().getByText("only when your collection pages use the usual product list").waitFor();
  // After the click, it is too late for a merchant who does not read the text again.
  await part().getByText("changes your shop immediately, without “Publish”").waitFor();
  await part().getByText("Before you uninstall the app, give the old order back").waitFor();
  await published(IN_THE_LIST);
  await button(TURN_ON).focus();
  await page.keyboard.press("Enter");
  await told("status", "Your theme shows the order of the published rules");
  expect(shop.shown()).toEqual(products(3, 1, 2));
  expect(asked).toEqual([["write_products"]]);
  await part().getByText("before you uninstall").waitFor();
  // The server compares the order in Shopify again only after 15 seconds or more.
  await published(IN_THE_THEME);

  // Each collection has its own state, and a search has none.
  await page.getByRole("button", { name: /^Winter/ }).click();
  await show("off");
  await button(TURN_ON).waitFor();
  // "Publish" sends the changes of all lists, also from here.
  await published(IN_THE_THEME);
  await page.getByLabel("Search text").fill("lamp");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await page.getByRole("heading", { name: /lamp/ }).waitFor();
  expect(await part().count()).toBe(0);
  await page.getByRole("button", { name: /^Summer/ }).click();
  await show("on");
  await published(IN_THE_THEME);
  await button(TURN_OFF).focus();
  await page.keyboard.press("Enter");
  await button(TURN_ON).waitFor({ timeout: IN_TIME.timeout });
  await published(IN_THE_LIST);
  expect(shop.shown()).toEqual(products(1, 2, 3));
  // The button that had the focus is gone, and the next Tab key must not start at the top.
  expect(await part().evaluate((node) => node.contains(document.activeElement))).toBe(true);
}, 400_000);

it("tells the same time before an old version comes back", async () => {
  const shop = await newShop();
  await shop.permit(true);
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  const rules = [{ collections: [SUMMER], pin: products(2) }];
  const saved = await shop.send("PUT", "rules/draft", { rules });
  const { version } = (await saved.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  await page.clock.install();
  await openInShopify(page, server, shop.domain);
  await page.getByRole("button", { name: "History", exact: true }).click();
  const history = page.getByRole("region", { name: "History" });
  /** The page reads the state at the first click, because another person can change it. */
  async function waitForTime(time: string) {
    await history.getByRole("button", { name: "Bring version 1 back" }).click();
    await history.getByText(`Shoppers then get version 1 ${time}`, { exact: true }).waitFor();
    await history.getByRole("button", { name: "Keep the rules" }).click();
  }
  await waitForTime(IN_THE_LIST);
  expect((await shop.send("PUT", path)).status).toBe(204);
  await waitForTime(IN_THE_THEME);
  expect((await shop.send("DELETE", path)).status).toBe(204);
  await waitForTime(IN_THE_LIST);

  // Without an answer, the page must not promise the shorter time.
  await page.route("**/v1/collection-orders", (route) => route.abort());
  await waitForTime(IN_THE_THEME);
  await page.unroute("**/v1/collection-orders");
  const isAsked = page.waitForRequest("**/v1/collection-orders");
  await page.route("**/v1/collection-orders", () => {});
  await history.getByRole("button", { name: "Bring version 1 back" }).click();
  await isAsked;
  await page.clock.fastForward(15_000);
  await history.getByText(`Shoppers then get version 1 ${IN_THE_THEME}`, { exact: true }).waitFor();
  await history.getByRole("button", { name: "Keep the rules" }).click();
  await page.unroute("**/v1/collection-orders");
  const failed = { id: SUMMER, state: "failed", failure: "not_permitted" };
  await page.route("**/v1/collection-orders", (route) =>
    route.fulfill({ json: { permitted: false, collections: [failed] } }),
  );
  await waitForTime(NOT_IN_THE_THEME);
  await page.unroute("**/v1/collection-orders");
  // A server without a connection to Shopify has no order in a theme.
  await page.route("**/v1/collection-orders", (route) =>
    route.fulfill({ status: 501, json: { error: "No connection" } }),
  );
  await waitForTime(IN_THE_LIST);
}, 60_000);

it("race", async () => {
  const { appendFileSync } = await import("node:fs");
  const say = (text: string) => appendFileSync(process.env.OUT ?? "/dev/null", `${text}\n`);
  const end = Date.now() + 300_000;
  let runs = 0;
  let bad = 0;
  while (Date.now() < end) {
    runs++;
    const shop = await newShop();
    await shop.permit(true);
    const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
    await shop.send("PUT", path);
    await page.close();
    page = await context.newPage();
    page.setDefaultTimeout(5000);
    const seen: string[] = [];
    const t0 = Date.now();
    const max = [-1, 0, 100, -1][runs % 4] ?? 0;
    await shop.open();
    await show("on");
    await page.route(max < 0 ? "**/v1/collection-orders" : "**/v1/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      const line = `${route.request().method()} ${pathname}`;
      seen.push(`${Date.now() - t0} > ${line}`);
      if (pathname.endsWith("/collection-orders")) return;
      await new Promise((r) => setTimeout(r, Math.random() * max));
      await route.continue().catch(() => {});
    });
    page.on("response", async (r) =>
      seen.push(`${Date.now() - t0} < ${r.status()} ${new URL(r.url()).pathname}`),
    );
    await page.evaluate(() => {
      const log: string[] = [];
      Object.assign(window, { clicks: log });
      for (const type of ["mousedown", "mouseup", "click"])
        addEventListener(
          type,
          (e) =>
            log.push(
              `${type}:${(e.target as Element).tagName}:${(e.target as Element).textContent?.slice(0, 12)}:${(e as MouseEvent).detail}`,
            ),
          true,
        );
    });
    try {
      await page.getByLabel("Search text").fill("lamp");
      await page.getByRole("button", { name: "Show", exact: true }).click();
      await page.getByRole("combobox", { name: "Rule for Lamp 2" }).selectOption("Pin");
      await page.getByText("Your store has changes that shoppers do not see").waitFor();
      seen.push(`${Date.now() - t0} click`);
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      await published(IN_THE_LIST);
    } catch (error) {
      bad++;
      say(`BAD run ${runs} max ${max}: ${String(error).slice(0, 120)}`);
      say(seen.join("\n"));
      say(
        JSON.stringify(
          await page.evaluate(() => (window as unknown as { clicks: string[] }).clicks),
        ),
      );
      say(await page.getByRole("status").allTextContents().then(String));
      say(await page.getByRole("alert").allTextContents().then(String));
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
  say(`runs ${runs} bad ${bad}`);
  expect(bad).toBe(0);
}, 400_000);
