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
/** The old list stays until the new one comes, and a click on it has no effect on the new one. */
async function select(name: "Summer" | "Winter") {
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await page.getByRole("heading", { name: new RegExp(`^${name}`) }).waitFor();
}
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
  await select("Winter");
  await show("off");
  await button(TURN_ON).waitFor();
  // "Publish" sends the changes of all lists, also from here.
  await published(IN_THE_THEME);
  await page.getByLabel("Search text").fill("lamp");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await page.getByRole("heading", { name: /lamp/ }).waitFor();
  expect(await part().count()).toBe(0);
  await select("Summer");
  await show("on");
  await published(IN_THE_THEME);
  await button(TURN_OFF).focus();
  await page.keyboard.press("Enter");
  await button(TURN_ON).waitFor({ timeout: IN_TIME.timeout });
  await published(IN_THE_LIST);
  expect(shop.shown()).toEqual(products(1, 2, 3));
  // The button that had the focus is gone, and the next Tab key must not start at the top.
  expect(await part().evaluate((node) => node.contains(document.activeElement))).toBe(true);
}, 120_000);

/** All collections with an order from Primrow, also when the person selected none. */
const sorted = () => page.getByRole("group", { name: "Collections that Primrow sorts" });
const isSorted = (count: number | string) =>
  sorted()
    .getByText(`Collections that Primrow sorts in your theme: ${count}`, { exact: true })
    .waitFor({ timeout: IN_TIME.timeout });

it("names each collection that the merchant must give back before they uninstall the app", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await shop.open();
  await isSorted(0);
  for (const name of [/^Summer/, /^Winter/]) {
    await page.getByRole("button", { name }).click();
    await show("off");
    await button(TURN_ON).click();
    await told("status", "Your theme shows the order of the published rules");
  }
  await isSorted(2);

  // A merchant who comes back after some months does not know which ones they selected.
  await page.reload();
  await isSorted(2);
  await sorted().locator("summary").focus();
  await page.keyboard.press("Enter");
  await sorted().getByText("Before you uninstall the app").waitFor();
  await sorted().getByText("open “Order in your Shopify theme”").waitFor();
  for (const [name, left] of [
    ["Summer", 1],
    ["Winter", 0],
  ] as const) {
    await sorted().getByRole("button", { name, exact: true }).click();
    await page.getByRole("heading", { name }).waitFor();
    await show("on");
    await button(TURN_OFF).click();
    await isSorted(left);
  }
  expect(await sorted().getByRole("button").count()).toBe(0);
  expect(await sorted().getByRole("list").count()).toBe(0);
  // The number is 0 only when Shopify has the old order.
  expect(shop.shown()).toEqual(products(1, 2, 3));
}, 120_000);

it("tells the correct number also when the person continues before the work is done", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await page.route("**/v1/collection-orders/*", async (route) => {
    // The server can ask Shopify for the permissions first.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  await shop.open();
  await isSorted(0);
  await show("off");
  await button(TURN_ON).click();
  await select("Winter");
  await show("off");
  await isSorted(1);
  await button(TURN_ON).click();
  await isSorted(2);
  await button(TURN_OFF).click();
  await select("Summer");
  await show("on");
  await button(TURN_OFF).click();
  await page.getByLabel("Search text").fill("lamp");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await page.getByRole("heading", { name: /lamp/ }).waitFor();
  await isSorted(0);
}, 120_000);

it("tells the correct number also when the person opens a different view and comes back", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await page.route("**/v1/collection-orders/*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  await shop.open();
  await isSorted(0);
  await show("off");
  await button(TURN_ON).click();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("heading", { name: "History", exact: true }).waitFor();
  await page.getByRole("button", { name: "Merchandising", exact: true }).click();
  await isSorted(1);
}, 60_000);

it("tells the work of a different person when somebody opens the line", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await shop.open();
  await isSorted(0);
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  const answer = await server.asMerchant(shop.domain, `/v1/${path}`, { method: "PUT" });
  expect(answer.status).toBe(204);
  await sorted().locator("summary").click();
  await isSorted(1);
}, 60_000);

it("does not replace a new number with an old answer", async () => {
  const shop = await newShop();
  await shop.permit(true);
  const old: { release?: () => void } = {};
  await page.route("**/v1/collection-orders", async (route) => {
    if (old.release) return route.continue();
    const response = await route.fetch();
    await new Promise<void>((resolve) => {
      old.release = resolve;
    });
    await route.fulfill({ response });
  });
  await openInShopify(page, server, shop.domain);
  await vi.waitFor(() => expect(old.release).toBeDefined(), WAIT);
  await select("Summer");
  await show("off");
  await button(TURN_ON).click();
  await isSorted(1);
  const isAnswered = page.waitForEvent("requestfinished", (request) =>
    request.url().endsWith("/v1/collection-orders"),
  );
  old.release?.();
  await isAnswered;
  await page.waitForTimeout(300);
  await isSorted(1);
}, 60_000);

it("tells the number also when the names do not come", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await shop.open();
  await show("off");
  await button(TURN_ON).click();
  await told("status", "Your theme shows the order of the published rules");
  let answer = () => {};
  const isAnswered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(/\/v1\/collections\?id=/, async (route) => {
    await isAnswered;
    await route.fulfill({ status: 500, json: { error: "The server has a fault." } });
  });
  await isSorted(1);
  await sorted().locator("summary").click();
  await sorted().getByText("Reading the names…").waitFor();
  answer();
  await sorted().getByText("The names are not available now").waitFor();
  await isSorted(1);
}, 60_000);

it("keeps the names and the focus when one read fails", async () => {
  const shop = await newShop();
  await shop.permit(true);
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  expect((await shop.send("PUT", path)).status).toBe(204);
  await vi.waitFor(() => expect(shop.shown()).toEqual(products(3, 1, 2)), IN_TIME);
  await page.clock.install();
  await openInShopify(page, server, shop.domain);
  await isSorted(1);
  await sorted().locator("summary").click();
  const summer = sorted().getByRole("button", { name: /^Summer/ });
  await summer.focus();
  let isFailing = true;
  await page.route("**/v1/collection-orders", (route) =>
    isFailing
      ? route.fulfill({ status: 500, json: { error: "The server has a fault." } })
      : route.continue(),
  );
  await page.clock.fastForward(30_000);
  await isSorted("not known");
  await sorted().getByText("This list can be old").waitFor();
  isFailing = false;
  await page.clock.fastForward(10_000);
  await isSorted(1);
  expect(await summer.evaluate((node) => node === document.activeElement)).toBe(true);
}, 60_000);

it("does not tell 0 when the page cannot know the collections that Primrow sorts", async () => {
  const shop = await newShop();
  await page.route("**/v1/collection-orders", (route) =>
    route.fulfill({ status: 500, json: { error: "The server has a fault." } }),
  );
  await shop.open();
  await isSorted("not known");
}, 60_000);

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

it("tells the time of the theme after a publication from a different view", async () => {
  const shop = await newShop();
  await shop.permit(true);
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  expect((await shop.send("PUT", path)).status).toBe(204);
  await shop.open();
  await show("on");
  let answer = () => {};
  const isAnswered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/v1/collection-orders", async (route) => {
    await isAnswered;
    await route.continue();
  });
  await page.getByLabel("Search text").fill("lamp");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  // The list before this one also has the product, and it stays until the new list comes.
  await page.getByRole("heading", { name: /lamp/ }).waitFor();
  await page.getByRole("combobox", { name: "Rule for Lamp 2" }).selectOption("Pin");
  await page.getByText("Your store has changes that shoppers do not see").waitFor();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  // The page knows the state from before.
  await published(IN_THE_THEME);
  await page.getByRole("button", { name: "Synonyms and redirects" }).click();
  // This view does not know the state yet, and the message does not wait for it.
  await published(IN_THE_LIST);
  answer();
  await published(IN_THE_THEME);
}, 60_000);

it("tells the time of the theme after a publication when a different person started the order", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await openInShopify(page, server, shop.domain);
  await isSorted(0);
  await page.getByLabel("Search text").fill("lamp");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await page.getByRole("heading", { name: /lamp/ }).waitFor();
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  expect((await shop.send("PUT", path)).status).toBe(204);
  await page.getByRole("combobox", { name: "Rule for Lamp 2" }).selectOption("Pin");
  await page.getByText("Your store has changes that shoppers do not see").waitFor();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await published(IN_THE_THEME);
}, 60_000);

it("promises no time for the theme after the permission is gone, also before the server fails", async () => {
  const shop = await newShop();
  await shop.permit(true);
  const saved = await shop.send("PUT", "rules/draft", {
    rules: [{ collections: [SUMMER], pin: products(2) }],
  });
  const { version } = (await saved.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  expect((await shop.send("PUT", path)).status).toBe(204);
  await vi.waitFor(() => expect(shop.shown()).toEqual(products(2, 1, 3)), IN_TIME);
  const state = async () => (await shop.send("GET", "collection-orders")).json();
  await vi.waitFor(async () => {
    expect(await state()).toMatchObject({ collections: [{ state: "written" }] });
  }, IN_TIME);
  await shop.permit(false);

  await shop.open();
  await published(NOT_IN_THE_THEME);
  await told("alert", "Primrow has no permission");
  expect(await part().getByText("Your theme shows the order").count()).toBe(0);
  expect(await part().getByText("less than a minute").count()).toBe(0);
  await select("Winter");
  await published(NOT_IN_THE_THEME);
  await page.getByLabel("Search text").fill("lamp");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await page.getByRole("heading", { name: /lamp/ }).waitFor();
  await published(NOT_IN_THE_THEME);
  await page.getByRole("button", { name: "Synonyms and redirects" }).click();
  await published(NOT_IN_THE_THEME);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: "Bring version 1 back" }).click();
  const inHistory = `Shoppers then get version 1 ${NOT_IN_THE_THEME}`;
  await page.getByText(inHistory, { exact: true }).waitFor();
  // The server did not try to write, so it knows no failure.
  expect(await state()).toEqual({
    permitted: false,
    collections: [{ id: SUMMER, state: "written" }],
  });

  // The theme also keeps the last order when Primrow cannot give the old one back.
  expect((await shop.send("DELETE", path)).status).toBe(204);
  await page.getByRole("button", { name: "Synonyms and redirects" }).click();
  await published(NOT_IN_THE_THEME);
}, 60_000);

it("changes nothing when the merchant refuses the permission", async () => {
  const shop = await newShop();
  await shop.open(() => false);
  await show("off");
  await button(TURN_ON).click();
  await told("alert", "Without this permission, nothing changes");
  await button(TURN_ON).waitFor();
  const answer = await shop.send("GET", "collection-orders");
  expect(await answer.json()).toEqual({ permitted: false, collections: [] });
}, 60_000);

it("tells when the permission is gone, and takes it again", async () => {
  const shop = await newShop();
  await shop.permit(true);
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  expect((await shop.send("PUT", path)).status).toBe(204);
  await vi.waitFor(() => expect(shop.shown()).toEqual(products(3, 1, 2)), IN_TIME);
  await shop.permit(false);
  const rules = [{ collections: [SUMMER], pin: products(2) }];
  const saved = await shop.send("PUT", "rules/draft", { rules });
  const { version } = (await saved.json()) as { version: number };
  await shop.send("POST", "rules/publish", { version });
  await vi.waitFor(async () => {
    const answer = await shop.send("GET", "collection-orders");
    expect(((await answer.json()) as { collections: object[] }).collections).toMatchObject([
      { failure: "not_permitted" },
    ]);
  }, IN_TIME);

  await shop.open(() => {
    shop.source.canWrite = true;
    return true;
  });
  // A problem is visible without a click.
  await told("alert", "Primrow has no permission");
  await published(NOT_IN_THE_THEME);
  expect(await part().getByText("less than a minute").count()).toBe(0);
  await button("Give the permission").click();
  await told("status", "Your theme shows the order of the published rules");
  await published(IN_THE_THEME);
  expect(shop.shown()).toEqual(products(2, 1, 3));

  // The end also needs the permission. After it, the order must not start again.
  shop.source.canWrite = false;
  await button(TURN_OFF).click();
  await told("alert", "Primrow has no permission");
  // The server can complete the end before the page asks for it the second time.
  let ends = 0;
  await page.route("**/v1/collection-orders/*", async (route) => {
    if (++ends === 2) {
      await vi.waitFor(async () => {
        const answer = await shop.send("GET", "collection-orders");
        expect(await answer.json()).toMatchObject({ collections: [] });
      }, IN_TIME);
    }
    await route.continue();
  });
  await button("Give the permission").click();
  await button(TURN_ON).waitFor({ timeout: IN_TIME.timeout });
  expect(ends).toBe(2);
  expect(await part().getByRole("alert").count()).toBe(0);
  expect(shop.shown()).toEqual(products(1, 2, 3));
}, 120_000);

it("ends the order also when the merchant refuses the permission", async () => {
  const shop = await newShop();
  await shop.permit(true);
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  expect((await shop.send("PUT", path)).status).toBe(204);
  await vi.waitFor(() => expect(shop.shown()).toEqual(products(3, 1, 2)), IN_TIME);
  await shop.permit(false);
  await shop.open(() => false);
  await told("alert", "Primrow has no permission");
  await button(TURN_OFF).click();
  await told("alert", "gives the old order back when it has the permission");
  await part().getByText("Order in your Shopify theme: problem").waitFor(IN_TIME);
  expect(shop.shown()).toEqual(products(3, 1, 2));
  await shop.permit(true);
  await show("off");
  expect(shop.shown()).toEqual(products(1, 2, 3));
  expect(await part().getByRole("alert").count()).toBe(0);
}, 60_000);

it("continues to read the state after an answer that failed", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await page.clock.install();
  await shop.open();
  await show("off");
  const abort = (route: Route) => route.abort();
  const refuse = (route: Route) =>
    route.fulfill({ status: 503, json: { error: "Not available now." } });
  // The page asks two times before it tells a failure.
  const failures = [abort, abort, refuse, refuse];
  await page.route("**/v1/collection-orders", (route) => {
    const fail = failures.shift();
    return fail ? fail(route) : route.continue();
  });
  await button(TURN_ON).click();
  await told("alert", "The server does not answer");
  await told("alert", "Not available now");
  await told("status", "Your theme shows the order of the published rules");
  expect(await part().getByRole("alert").count()).toBe(0);

  // A different person turns it off.
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  expect((await shop.send("DELETE", path)).status).toBe(204);
  await vi.waitFor(() => expect(shop.shown()).toEqual(products(1, 2, 3)), IN_TIME);
  await page.clock.fastForward(30_000);
  await button(TURN_ON).waitFor();
}, 60_000);

it("reads the state again when the server gives no answer", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await page.clock.install();
  await shop.open();
  await show("off");
  let reads = 0;
  await page.route("**/v1/collection-orders", (route) => {
    // The first request stays open.
    if (++reads > 1) return route.continue();
  });
  await button(TURN_ON).click();
  await vi.waitFor(() => expect(reads).toBe(1), WAIT);
  await page.clock.fastForward(15_000);
  await told("alert", "The server does not answer");
  await told("status", "Your theme shows the order of the published rules");
  expect(await part().getByRole("alert").count()).toBe(0);
}, 60_000);

it("shows a lost request as a failure, but not a lost answer", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await shop.open();
  await show("off");
  const changes = "**/v1/collection-orders/*";
  await page.route(changes, (route) => route.abort(), { times: 1 });
  await button(TURN_ON).click();
  await told("alert", "The server does not answer");
  await button(TURN_ON).waitFor();

  await page.route(
    changes,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await button(TURN_ON).click();
  await told("status", "Your theme shows the order of the published rules");
  expect(await part().getByRole("alert").count()).toBe(0);

  // A different person ends it, and the page does not know that.
  const path = `collection-orders/${encodeURIComponent(SUMMER)}`;
  expect((await shop.send("DELETE", path)).status).toBe(204);
  await vi.waitFor(async () => {
    const answer = await shop.send("GET", "collection-orders");
    expect(await answer.json()).toMatchObject({ collections: [] });
  }, IN_TIME);
  await button(TURN_OFF).click();
  await button(TURN_ON).waitFor();
  expect(await part().getByRole("alert").count()).toBe(0);
}, 60_000);

it("goes on when the answer to a change never comes", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await page.clock.install();
  await shop.open();
  await show("off");
  // The server does the work, but the page does not learn it.
  await page.route("**/v1/collection-orders/*", (route) => void route.fetch());
  await button(TURN_ON).click();
  await vi.waitFor(() => expect(shop.shown()).toEqual(products(3, 1, 2)), IN_TIME);
  await page.getByRole("button", { name: /^Winter/ }).click();
  await page.clock.fastForward(15_000);
  await isSorted(1);
  await page.getByRole("button", { name: "Synonyms and redirects" }).click();
  await published(IN_THE_THEME);
}, 60_000);

it("does not show an old state that arrives late", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await page.clock.install();
  await shop.open();
  await show("off");
  await button(TURN_ON).click();
  await told("status", "Your theme shows the order of the published rules");
  const [isRead, late] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  await page.route(
    "**/v1/collection-orders",
    async (route) => {
      const response = await route.fetch();
      isRead.resolve();
      await late.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.clock.fastForward(30_000);
  await isRead.promise;
  await button(TURN_OFF).click();
  await button(TURN_ON).waitFor({ timeout: IN_TIME.timeout });
  const arrives = page.waitForResponse("**/v1/collection-orders");
  late.resolve();
  await arrives;
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(await button(TURN_ON).isVisible()).toBe(true);
}, 60_000);

it("shows nothing when the server has no connection to Shopify", async () => {
  const shop = await newShop();
  await shop.open();
  const isRead = page.waitForResponse("**/v1/collection-orders");
  await page.route("**/v1/collection-orders", (route) =>
    route.fulfill({ status: 501, json: { error: "No connection" } }),
  );
  await page.getByRole("button", { name: /^Winter/ }).click();
  await isRead;
  await page.getByRole("heading", { name: /Winter/ }).waitFor();
  await vi.waitFor(async () => expect(await part().count()).toBe(0), WAIT);
  await page.reload();
  await page.getByRole("button", { name: /^Winter/ }).waitFor();
  expect(await sorted().count()).toBe(0);
}, 60_000);

it("leaves the focus where the person works, and tells about a failure after they left", async () => {
  const shop = await newShop();
  await shop.permit(true);
  await shop.open();
  const answers: (() => void)[] = [];
  await page.route("**/v1/collection-orders/*", async (route) => {
    await new Promise<void>((resolve) => answers.push(resolve));
    await (answers.length === 1
      ? route.continue()
      : route.fulfill({ status: 500, json: { error: "The server has a fault." } }));
  });
  await show("off");
  await button(TURN_ON).click();
  await vi.waitFor(() => expect(answers).toHaveLength(1), WAIT);
  const field = page.getByLabel("Search text");
  await field.pressSequentially("red ");
  answers[0]?.();
  await told("status", "Your theme shows the order of the published rules");
  await page.keyboard.type("lamp");
  expect(await field.inputValue()).toBe("red lamp");

  await button(TURN_OFF).click();
  await vi.waitFor(() => expect(answers).toHaveLength(2), WAIT);
  await select("Winter");
  await show("off");
  answers[1]?.();
  await page.getByRole("alert").filter({ hasText: "The server has a fault" }).waitFor();
}, 60_000);

it("tells the person what to do when Shopify cannot open its dialog", async () => {
  const shop = await newShop();
  await shop.open(() => {
    throw new Error("E42 of the bridge");
  });
  await show("off");
  await button(TURN_ON).click();
  await told("alert", "Shopify did not ask for the permission");
  expect(await part().getByText("E42").count()).toBe(0);
}, 60_000);

it("shows a viewer the state, but no button", async () => {
  const shop = await newShop();
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const list = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await list.json()) as { people: { id: string; isYou: boolean }[] };
  const { id } = people.find(({ isYou }) => !isYou) ?? {};
  await server.asMerchant(shop.domain, `/v1/people/${id}`, {
    method: "PUT",
    body: JSON.stringify({ role: "viewer" }),
  });
  await shop.permit(true);
  const winter = `/v1/collection-orders/${encodeURIComponent(gid("Collection", 2))}`;
  expect((await server.asMerchant(shop.domain, winter, { method: "PUT" })).status).toBe(204);
  await shop.open(undefined, VIEWER);
  await show("off");
  await part().getByText("the order that you selected in Shopify").waitFor();
  expect(await part().getByRole("button").count()).toBe(0);
  // The advice is for a person who can do it.
  await isSorted(1);
  await sorted().locator("summary").click();
  await sorted().getByRole("button", { name: "Winter", exact: true }).waitFor();
  expect(await sorted().getByText("uninstall").count()).toBe(0);
  expect(
    await part()
      .getByText(/Show this order in your theme|uninstall/)
      .count(),
  ).toBe(0);
}, 60_000);

it("tells a person outside of the Shopify admin where to give the permission", async () => {
  const shop = await newShop();
  // A session of a person who signed in with an email.
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: { email: "eda@example.com", stores: [{ id: "1", name: shop.domain }] },
    }),
  );
  await page.route("**/v1/**", (route) =>
    route.continue({
      headers: {
        ...route.request().headers(),
        authorization: `Bearer ${server.idToken(shop.domain, "1")}`,
      },
    }),
  );
  await page.goto(server.url);
  await select("Summer");
  await show("off");
  await part().getByText("Open Primrow in the Shopify admin").waitFor();
  expect(await part().getByRole("button").count()).toBe(0);
  await shop.permit(true);
  await page.reload();
  await select("Summer");
  await show("off");
  await button(TURN_ON).click();
  await told("status", "Your theme shows the order of the published rules");
}, 60_000);
