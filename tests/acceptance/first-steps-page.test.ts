// UMA-376: a new merchant sees which steps are complete, and if the shoppers get answers from Primrow.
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
import { startTheme, type Theme } from "./theme.ts";

const WAIT = { timeout: 30_000, interval: 500 };
const [OWNER, EDITOR, VIEWER] = ["1", "2", "3"];
const CATALOG = "Your catalog is in Primrow";
const THEME = "Primrow in your Shopify theme";
const LIVE = "Show Primrow to your shoppers";
const RULE = "Publish your first rule";
const ORDERS = "Count the orders";
/** What Shopify tells each page of the shop that the shoppers see. */
const MAIN = { theme: { role: "main" } };

let database: TestDatabase;
let shopify: FalseShopify;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let theme: Theme;
let storefront: Awaited<ReturnType<typeof startTheme>>;
let shops = 0;

beforeAll(async () => {
  browser = await startBrowser();
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  [shopify, pages] = await Promise.all([startFalseShopify(), buildPages()]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, (url) => ({
    PUBLIC_URL: url,
    TRUSTED_PROXIES: "1",
    ADMIN_DIR: pages.folder,
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  }));
  await server.start();
  theme = {
    products: [],
    collections: { summer: 1 },
    country: "GB",
    language: "en",
    root: "/",
    settings: {},
    layout: "<html><head></head><body>{block}</body></html>",
  };
  storefront = await startTheme(theme);
}, 300_000);
afterAll(async () => {
  await Promise.all([browser?.close(), server?.crash(), storefront?.close()]);
  await Promise.all([shopify?.close(), database?.stop(), pages?.remove()]);
});

let context: BrowserContext;
let page: Page;
let errors: string[];
async function newPage() {
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
}
beforeEach(async () => {
  errors = [];
  await newPage();
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

const list = () => page.getByRole("region", { name: "First steps" });
const step = (name: string) => list().getByRole("listitem").filter({ hasText: name });
const waitForStep = (name: string, state: "Complete" | "Not complete" | "Not known") =>
  step(name).getByRole("img", { name: state, exact: true }).waitFor();
const button = (name: string) => page.getByRole("button", { name });
/** The person works below the list. The buttons are there after the server told the role. */
async function heightOfList() {
  await step(RULE).getByRole("button").waitFor();
  return (await list().boundingBox())?.height;
}
/** The page reads the state again when the merchant comes back from a different tab. */
const comeBack = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

/** A shop with an owner, an editor and a viewer. Its search operates. */
async function newShop() {
  const domain = `steps-${++shops}.myshopify.com`;
  const shop = await installShop(server, shopify, domain, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [
      { id: 1, title: "Linen shirt" },
      { id: 2, title: "Wool hat" },
    ],
    collections: [{ id: 1, title: "Summer", productIds: [1, 2] }],
  });
  for (const [id, first_name] of [
    [EDITOR, "Eda"],
    [VIEWER, "Vic"],
  ] as const) {
    const email = `${first_name.toLowerCase()}${shops}@example.com`;
    shop.source.staff[id] = {
      ...{ first_name, last_name: "Example", email },
      ...{ email_verified: true, account_owner: false },
    };
    expect((await server.openApp(domain, id)).status).toBe(200);
  }
  const answer = await server.asMerchant(domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; name: string }[] };
  const vic = people.find(({ name }) => name.startsWith("Vic"));
  const change = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  expect((await server.asMerchant(domain, `/v1/people/${vic?.id}`, change)).status).toBe(200);
  await vi.waitFor(async () => {
    const found = await shop.search("collections/gid%3A%2F%2Fshopify%2FCollection%2F1/products");
    expect(((await found.json()) as { total?: number }).total).toBe(2);
  }, WAIT);
  return shop;
}
type TestShop = Awaited<ReturnType<typeof newShop>>;

/** Gives the theme its connection, as the server does some minutes after the import. */
async function connect({ domain, source }: TestShop) {
  const text = await vi.waitFor(async () => {
    await shopifyDriver.requestComparison(database.url, domain, "recent");
    const value = source.appMetafields["primrow.connection"];
    expect(value).toBeDefined();
    return value ?? "";
  }, WAIT);
  return JSON.parse(text) as { url: string; key: string };
}

/** Opens a page of the shop, and gives the addresses of the searches. */
async function visit(connection: Theme["connection"], path: string, global: object = MAIN) {
  theme.connection = connection;
  const shopper = await browser.newContext();
  try {
    await shopper.addInitScript((Shopify) => Object.assign(window, { Shopify }), global);
    const tab = await shopper.newPage();
    const requests: { method: string; url: string }[] = [];
    // The devtools show the question before a request with a header, and Playwright does not.
    const devtools = await shopper.newCDPSession(tab);
    await devtools.send("Network.enable");
    devtools.on("Network.requestWillBeSent", ({ request }) => {
      if (request.url.startsWith(server.url)) requests.push(request);
    });
    await tab.goto(storefront.url + path);
    await tab.locator("[data-state=ready]").waitFor({ timeout: 10_000 });
    return requests;
  } finally {
    await shopper.close();
  }
}

async function publish(shop: TestShop) {
  const draft = await shop.send("PUT", "rules/draft", {
    rules: [{ queries: ["hat"], pin: ["gid://shopify/Product/2"] }],
  });
  const { version } = (await draft.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
}

/** A wrong "complete" can come some moments after the search. */
async function staysNotLive() {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await page.reload();
  await waitForStep(THEME, "Complete");
  await waitForStep(LIVE, "Not complete");
}

it("leads a new merchant from the import to the first rule", { timeout: 90_000 }, async () => {
  const shop = await newShop();
  const reads: string[] = [];
  page.on("request", (request) => reads.push(new URL(request.url()).pathname));
  await openInShopify(page, server, shop.domain);
  await waitForStep(CATALOG, "Complete");
  await waitForStep(THEME, "Not complete");
  await waitForStep(LIVE, "Not complete");
  await waitForStep(RULE, "Not complete");
  await waitForStep(ORDERS, "Not complete");
  await step(ORDERS).getByText("optional").waitFor();
  // The page tells each fact one time.
  for (const fact of [CATALOG, THEME]) expect(await page.getByText(fact).count(), fact).toBe(1);

  const connection = await connect(shop);
  await comeBack();
  await waitForStep(THEME, "Complete");
  // The page and its view read the store one time each. Only an import that ends now is a reason to
  // read it again.
  expect(reads.filter((path) => path === "/v1/store")).toHaveLength(2);
  await waitForStep(LIVE, "Not complete");
  // The connection alone does not show a product, so this step names the work.
  await step(LIVE).getByText("Add the products to your theme").waitFor();

  const link = step(LIVE).getByRole("link", { name: "search page of your shop" });
  expect(await link.getAttribute("href")).toBe(`https://${shop.domain}/search`);
  expect(await link.getAttribute("target")).toBe("_blank");
  // A new shop has a visitor password, and the link then opens only the page for it.
  const help =
    "Does your shop ask for a password? In the Shopify admin, open “Online Store” and click “Preview store”. Then open the search page there.";
  await step(LIVE).getByText(help).waitFor({ timeout: 1000 });
  await step(LIVE)
    .getByText("in the theme editor or in the preview of a different theme does not count")
    .waitFor({ timeout: 1000 });
  const requests = await visit(connection, "/search");
  // A question before each search makes it slower.
  expect(requests.map(({ method }) => method)).toEqual(["GET"]);
  await comeBack();
  await waitForStep(LIVE, "Complete");

  // The merchant uses a different view, and the step opens the correct one.
  await button("History").click();
  await step(RULE).getByRole("button").click();
  expect(await button("Merchandising").getAttribute("aria-current")).toBe("page");
  expect(await button("Merchandising").evaluate((one) => one === document.activeElement)).toBe(
    true,
  );
  await button("Summer").click();
  await page.getByRole("combobox", { name: "Rule for Wool hat" }).selectOption("Pin");
  await page.getByText("Your store has changes that shoppers do not see").waitFor();
  const height = await heightOfList();
  await button("Publish").click();
  await waitForStep(RULE, "Complete");
  // The list stays until the next visit, so that the page does not move below the mouse.
  await list().getByText("All necessary steps are complete").waitFor();
  expect(await heightOfList()).toBe(height);
  await waitForStep(ORDERS, "Not complete");

  await page.reload();
  await page.getByText(CATALOG).waitFor();
  await page.getByText(`${THEME}: connected`).waitFor();
  await button("Summer").waitFor();
  expect(await list().count()).toBe(0);

  // A problem of Shopify is not a reason to show the list again.
  const failure = { status: 502, json: { error: "Shopify does not answer" } };
  await page.route("**/shopify/theme", (route) => route.fulfill(failure));
  await page.reload();
  await page.getByText(`${THEME}: not known`).waitFor();
  await button("Summer").waitFor();
  expect(await list().count()).toBe(0);
});

/** A shop with an import that does not end before `source.isHeld` is false. */
async function openDuringImport() {
  const domain = `steps-${++shops}.myshopify.com`;
  const source = shopify.addShop(domain, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [
      {
        id: 1,
        title: "Linen shirt",
        option: { name: "Size" },
        variants: [{ value: "M", price: 40 }],
      },
    ],
    collections: [{ id: 1, title: "Summer", productIds: [1] }],
  });
  source.isHeld = true;
  expect((await server.openApp(domain)).status).toBe(200);
  // The import reads the markets first, and the collections last.
  await vi.waitFor(async () => {
    const answer = await server.asMerchant(domain, "/v1/store");
    expect(((await answer.json()) as { markets: object[] }).markets).toHaveLength(1);
  }, WAIT);
  return { domain, source };
}

/**
 * Until the import continues, the page gets no market, as in the first second of an installation.
 * Gives the number of these answers.
 */
async function hideMarkets(source: { isHeld: boolean }) {
  let answers = 0;
  await page.route("**/v1/store", async (route) => {
    if (!source.isHeld) return route.continue();
    const answer = await route.fetch();
    await route.fulfill({ json: { ...(await answer.json()), markets: [] } });
    answers++;
  });
  return () => answers;
}

it("shows the collections when the first import ends", { timeout: 60_000 }, async () => {
  const { domain, source } = await openDuringImport();
  await openInShopify(page, server, domain);
  await page.getByText("Primrow imports your catalog").waitFor();
  await page.getByRole("searchbox", { name: "Find a collection" }).waitFor();
  expect(await button("Summer").count()).toBe(0);
  source.isHeld = false;
  await button("Summer").waitFor(WAIT);
  await waitForStep(CATALOG, "Complete");
});

it("shows the collections also when the page was faster than the import of the markets", {
  timeout: 60_000,
}, async () => {
  const { domain, source } = await openDuringImport();
  await hideMarkets(source);
  await openInShopify(page, server, domain);
  await page.getByText("Primrow imports your catalog").waitFor();
  await page.getByText("Your collections come here after the import").waitFor();
  // This is no error, and the merchant has no work.
  expect(await page.getByRole("alert").allTextContents()).toEqual([]);
  expect(await page.getByText("Load this page again").count()).toBe(0);
  source.isHeld = false;
  await button("Summer").waitFor(WAIT);
});

it("keeps the work of a person when the import ends", { timeout: 60_000 }, async () => {
  const { domain, source } = await openDuringImport();
  await openInShopify(page, server, domain);
  await page.getByText("Primrow imports your catalog").waitFor();
  const text = page.getByRole("searchbox", { name: "Search text" });
  await text.fill("linen");
  source.isHeld = false;
  await button("Summer").waitFor(WAIT);
  expect(await text.inputValue()).toBe("linen");
});

it("keeps the work also when the server does not answer after the import", {
  timeout: 60_000,
}, async () => {
  const { domain, source } = await openDuringImport();
  await openInShopify(page, server, domain);
  const text = page.getByRole("searchbox", { name: "Search text" });
  await text.fill("linen");
  const failed = page.waitForResponse((answer) => answer.status() === 503, WAIT);
  await page.route("**/v1/store", (route) =>
    route.fulfill({ status: 503, json: { error: "The database does not answer" } }),
  );
  source.isHeld = false;
  await failed;
  await button("Summer").waitFor(WAIT);
  expect(await text.inputValue()).toBe("linen");
});

it("keeps the work when the first answer is later than the end of the import", {
  timeout: 60_000,
}, async () => {
  const { domain, source } = await openDuringImport();
  let release = () => {};
  const isReleased = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = 0;
  let late = 0;
  await page.route("**/v1/store", async (route) => {
    if (!source.isHeld) return route.continue();
    const answer = await route.fetch();
    held++;
    await isReleased;
    await route.fulfill({ json: { ...(await answer.json()), markets: [] } });
    late++;
  });
  await openInShopify(page, server, domain);
  // The page reads the store one time, and the view reads it again.
  await vi.waitFor(() => expect(held).toBe(2), WAIT);
  source.isHeld = false;
  await button("Summer").waitFor(WAIT);
  const text = page.getByRole("searchbox", { name: "Search text" });
  await text.fill("linen");
  release();
  await vi.waitFor(() => expect(late).toBe(2), WAIT);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(await text.inputValue()).toBe("linen");
  expect(await button("Summer").count()).toBe(1);
});

/** The server gives an old answer before the end of the import, and then an error. */
const failAfterImport = (source: { isHeld: boolean }, path: string, old: object) =>
  page.route(path, (route) =>
    source.isHeld
      ? route.fulfill({ json: old })
      : route.fulfill({ status: 503, json: { error: "The database does not answer" } }),
  );
const noAnswer = () => page.getByRole("alert").getByText("The database does not answer");

it("keeps the collections when the server does not answer after the import", {
  timeout: 60_000,
}, async () => {
  const { domain, source } = await openDuringImport();
  await failAfterImport(source, "**/v1/collections?*", {
    collections: [{ id: "gid://shopify/Collection/1", title: "Summer", products: 1 }],
    total: 1,
    page: 1,
  });
  await openInShopify(page, server, domain);
  await button("Summer").waitFor(WAIT);
  source.isHeld = false;
  await noAnswer().waitFor(WAIT);
  expect(await button("Summer").count()).toBe(1);
});

it("keeps the selected filter when the server does not answer after the import", {
  timeout: 60_000,
}, async () => {
  const { domain, source } = await openDuringImport();
  await failAfterImport(source, "**/v1/filters/available", { filters: [{ name: "Size" }] });
  await openInShopify(page, server, domain);
  await button("Filters").click();
  const name = page.getByRole("combobox", { name: "Add a filter" });
  await name.selectOption("Size", WAIT);
  source.isHeld = false;
  await noAnswer().waitFor(WAIT);
  expect(await name.inputValue({ timeout: 1000 })).toBe("Size");
});

it("tells that the import is complete only when shoppers can search", {
  timeout: 60_000,
}, async () => {
  const { domain, source } = await openDuringImport();
  const readState = async () =>
    ((await (await server.readImport(domain)).json()) as { state: string }).state;
  expect(await readState()).toBe("running");
  source.isHeld = false;
  await vi.waitFor(async () => expect(await readState()).toBe("done"), { ...WAIT, interval: 20 });
  expect((await server.asMerchant(domain, "/v1/filters/available")).status).toBe(200);
});

it("shows the filters of the products when the first import ends", {
  timeout: 60_000,
}, async () => {
  const { domain, source } = await openDuringImport();
  const countAnswers = await hideMarkets(source);
  await openInShopify(page, server, domain);
  // The page reads the store one time, and each view reads it again.
  await vi.waitFor(() => expect(countAnswers()).toBe(2), WAIT);
  await button("Filters").click();
  await vi.waitFor(() => expect(countAnswers()).toBe(3), WAIT);
  await page.getByText("Your store has no filters").waitFor();
  const size = page.getByRole("option", { name: "Size" });
  expect(await size.count()).toBe(0);
  source.isHeld = false;
  await size.waitFor({ ...WAIT, state: "attached" });
  expect(await page.getByRole("alert").allTextContents()).toEqual([]);
  // The preview needs a market.
  await page.getByRole("combobox", { name: "Add a filter" }).selectOption("Size");
  await button("Add the filter").click();
  await page.getByRole("list", { name: "Preview of Size" }).getByText("M").waitFor();
});

it("shows the filters also when the search index gets the last products after the import", {
  timeout: 60_000,
}, async () => {
  const { domain, source } = await openDuringImport();
  const answers = { before: 0, after: 0 };
  await page.route("**/v1/filters/available", async (route) => {
    const time = source.isHeld ? "before" : "after";
    const answer = await route.fetch();
    // During the import, the store can have no search index, and the answer is then an error.
    if (time === "before" || answer.ok()) answers[time]++;
    if (!answer.ok()) return route.fulfill({ response: answer });
    const body = (await answer.json()) as { filters: { name: string }[] };
    // The first read after the import comes before the products are in the index.
    if (time === "after" && answers.after === 1)
      body.filters = body.filters.filter(({ name }) => !name.startsWith("option."));
    await route.fulfill({ json: body });
  });
  await openInShopify(page, server, domain);
  await button("Filters").click();
  await vi.waitFor(() => expect(answers.before).toBe(1), WAIT);
  source.isHeld = false;
  const size = page.getByRole("option", { name: "Size" });
  await size.waitFor({ ...WAIT, state: "attached" });
  expect(answers.after).toBeGreaterThan(1);
});

it("completes with the first list of a collection also", { timeout: 60_000 }, async () => {
  const shop = await newShop();
  const connection = await connect(shop);
  await openInShopify(page, server, shop.domain);
  await waitForStep(LIVE, "Not complete");
  await visit(connection, "/collections/summer");
  await comeBack();
  await waitForStep(LIVE, "Complete");
});

it("does not count what is not from the shop of the shoppers", { timeout: 90_000 }, async () => {
  const shop = await newShop();
  const connection = await connect(shop);
  await openInShopify(page, server, shop.domain);
  await waitForStep(LIVE, "Not complete");

  // The theme editor before "Save", its picture of a new block, and a theme that nobody published.
  await visit(connection, "/search", { ...MAIN, designMode: true });
  await visit(connection, "/search", { ...MAIN, visualPreviewMode: true });
  await visit(connection, "/search", { theme: { role: "unpublished" } });
  await staysNotLive();

  // The script of an old version does not tell where it is.
  const query = new URLSearchParams({ key: connection.key, country: "GB", locale: "en" });
  expect((await fetch(`${server.url}/v1/search?${query}`)).status).toBe(200);
  await staysNotLive();

  // A different storefront has its own key.
  await visit({ ...connection, key: shop.publicKey }, "/search");
  await staysNotLive();
  await step(LIVE).getByText("your own storefront").waitFor();
});

it("shows a viewer the states, and no work that the role does not permit", async () => {
  const shop = await newShop();
  await openInShopify(page, server, shop.domain, VIEWER);
  await waitForStep(CATALOG, "Complete");
  await waitForStep(RULE, "Not complete");
  await list().getByText("An owner or an editor").waitFor();
  expect(await step(RULE).getByRole("button").count()).toBe(0);
  expect(await step(ORDERS).getByRole("button").count()).toBe(0);
  await context.close();

  await newPage();
  await openInShopify(page, server, shop.domain, EDITOR);
  await step(RULE).getByRole("button").waitFor();
  await step(ORDERS).getByRole("button").click();
  expect(await button("Reports").getAttribute("aria-current")).toBe("page");
  expect(await list().getByText("An owner or an editor").count()).toBe(0);
});

it("stays closed for the person who closed it, on each computer", async () => {
  const shop = await newShop();
  for (const user of [OWNER, VIEWER]) {
    await openInShopify(page, server, shop.domain, user);
    await waitForStep(RULE, "Not complete");
    await list().getByRole("button", { name: "Close this list" }).click();
    await vi.waitFor(async () => expect(await list().count()).toBe(0), WAIT);
    // The facts without a different place stay.
    await page.getByText(CATALOG).waitFor();
    await page.getByText(`${THEME}: not connected yet`).waitFor();
    // A person without a mouse continues at the same place.
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    await context.close();

    await newPage();
    await openInShopify(page, server, shop.domain, user);
    await page.getByText(`${THEME}: not connected yet`).waitFor();
    await button("Merchandising").waitFor();
    expect(await list().count()).toBe(0);
    await context.close();
    await newPage();
  }
  // Each person decides for themselves.
  await openInShopify(page, server, shop.domain, EDITOR);
  await waitForStep(RULE, "Not complete");
});

it("keeps the list when the server cannot save that it is closed", async () => {
  const shop = await newShop();
  await openInShopify(page, server, shop.domain);
  await waitForStep(RULE, "Not complete");
  await page.route("**/shopify/first-steps", (route) =>
    route.fulfill({ status: 500, json: { error: "The server has a problem" } }),
  );
  await list().getByRole("button", { name: "Close this list" }).click();
  await list().getByRole("alert").getByText("The server has a problem").waitFor();
  await waitForStep(RULE, "Not complete");
});

it("shows all other steps when one of them has no answer", { timeout: 60_000 }, async () => {
  const shop = await newShop();
  await publish(shop);
  await openInShopify(page, server, shop.domain);
  await waitForStep(RULE, "Complete");
  const usual = { [CATALOG]: "Complete", [THEME]: "Not complete", [RULE]: "Complete" } as const;
  for (const [path, lost] of Object.entries({
    "**/shopify/import": ["The progress of the import is not available now"],
    "**/v1/rules/versions": [RULE],
    "**/v1/order-tracking": [ORDERS],
  })) {
    for (const isSilent of [false, true]) {
      await page.route(path, (route) => {
        // Without an answer, the request waits until the page closes.
        if (!isSilent) return route.fulfill({ status: 500, json: { error: "A problem" } });
      });
      await page.reload();
      for (const [name, state] of Object.entries(usual)) {
        if (name === lost[0] || (name === CATALOG && path.includes("import"))) continue;
        await waitForStep(name, state);
      }
      if (!isSilent) for (const name of lost) await waitForStep(name, "Not known");
      await page.unroute(path);
    }
  }
});

it("shows the other steps when Shopify does not tell the state of the theme", async () => {
  const shop = await newShop();
  await page.route("**/shopify/theme", (route) =>
    route.fulfill({ status: 502, json: { error: "Shopify does not answer" } }),
  );
  await openInShopify(page, server, shop.domain);
  await waitForStep(CATALOG, "Complete");
  await waitForStep(THEME, "Not known");
  await waitForStep(LIVE, "Not known");
  await waitForStep(RULE, "Not complete");
});

it("asks for the state of the theme one time, and shows the newest answer", async () => {
  const shop = await newShop();
  let count = 0;
  const { promise: isReleased, resolve: release } = Promise.withResolvers<void>();
  await page.route("**/shopify/theme", async (route) => {
    const isFirst = ++count === 1;
    // Shopify is slow, and the merchant comes back before its first answer.
    if (isFirst) await isReleased;
    await route.fulfill({ json: { state: isFirst ? "waiting" : "connected" } });
  });
  await openInShopify(page, server, shop.domain);
  await waitForStep(RULE, "Not complete");
  for (let i = 0; i < 5; i++) await comeBack();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(count, "one open request").toBe(1);
  release();
  await waitForStep(THEME, "Complete");
  expect(count, "one more for all returns").toBe(2);

  // The merchant leaves the page.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(count, "nobody looks at the page").toBe(2);
});

it("shows if the server counts the orders, and hides the step when it cannot", async () => {
  const shop = await newShop();
  let answer: { status?: number; json: object } = { json: { state: "on" } };
  await page.route("**/v1/order-tracking", (route) => route.fulfill(answer));
  await openInShopify(page, server, shop.domain);
  await waitForStep(ORDERS, "Complete");

  answer = { status: 501, json: { error: "This server has no connection to Shopify" } };
  await page.reload();
  await waitForStep(RULE, "Not complete");
  await vi.waitFor(async () => expect(await step(ORDERS).count()).toBe(0), WAIT);
});

it.each([
  { orders: { json: { state: "on" } }, name: "the server counts the orders" },
  { orders: { status: 501, json: { error: "No connection" } }, name: "it cannot count them" },
])("does not move the page after late answers, when $name", async ({ orders }) => {
  const shop = await newShop();
  const { promise: isReleased, resolve: release } = Promise.withResolvers<void>();
  const answers = { "/v1/order-tracking": orders, "/shopify/theme": { json: { state: "live" } } };
  for (const [path, answer] of Object.entries(answers)) {
    await page.route(`**${path}`, async (route) => {
      await isReleased;
      await route.fulfill(answer);
    });
  }
  await openInShopify(page, server, shop.domain);
  await waitForStep(RULE, "Not complete");
  const before = await heightOfList();
  release();
  await waitForStep(LIVE, "Complete");
  if (!("status" in orders)) await waitForStep(ORDERS, "Complete");
  else await vi.waitFor(async () => expect(await step(ORDERS).count()).toBe(0), WAIT);
  expect(await heightOfList()).toBe(before);
});

it("shows the list from the start, also before an answer tells which step is open", async () => {
  const shop = await newShop();
  await publish(shop);
  const { promise: isReleased, resolve: release } = Promise.withResolvers<void>();
  for (const path of ["/shopify/theme", "/v1/rules/versions", "/v1/order-tracking"]) {
    await page.route(`**${path}`, async (route) => {
      await isReleased;
      await route.continue();
    });
  }
  await openInShopify(page, server, shop.domain);
  await step(RULE).getByRole("button").waitFor();
  await waitForStep(CATALOG, "Complete");
  const place = async () => (await button("Merchandising").boundingBox())?.y;
  const before = await place();
  release();
  await waitForStep(LIVE, "Not complete");
  await waitForStep(RULE, "Complete");
  expect(await place(), "the page moved below the merchant").toBe(before);
});
