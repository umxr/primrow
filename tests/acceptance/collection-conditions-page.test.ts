// A person selects a collection by its name for a rule about many products, in a real browser.
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestCollection } from "./shopify-store.ts";

const WAIT = { timeout: 5000 };
/** The first index of a store. */
const IN_TIME = { timeout: 15_000, interval: 200 };
const VIEWER = "2";
const [SALE, NEW] = [gid("Collection", 1), gid("Collection", 2)];
const pathOf = (id: number) => `collections/${encodeURIComponent(gid("Collection", id))}/products`;
const [LINEN, HAT, BELT] = ["Linen shirt", "Wool hat", "Leather belt"] as [string, string, string];
const inside = (...values: string[]) => ({ filter: "collection", values });
const COLLECTIONS: TestCollection[] = [
  { id: 1, title: "Sale", productIds: [1, 2, 3] },
  { id: 2, title: "New season", productIds: [3] },
  { id: 3, title: "Hats", productIds: [2] },
];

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

const button = (name: string | RegExp) => page.getByRole("button", { name });
const cards = () => page.getByRole("list", { name: "Products", exact: true });
const waitForOrder = (...expected: string[]) =>
  vi.waitFor(async () => {
    expect(await cards().getByRole("heading").allTextContents()).toEqual(expected);
  }, WAIT);
const form = () => page.getByRole("form", { name: "Add a rule for many products" });
const field = () => form().getByRole("searchbox", { name: "Collection" });
const found = () => form().getByRole("list", { name: "Collections to select" });
const conditions = () => page.getByRole("list", { name: "Rules for many products" });
/** The text of each rule, without its button. */
const texts = () => conditions().getByRole("listitem").locator("> span").allTextContents();
async function select(action: "boost" | "bury" | "hide", by = "collection") {
  await form().getByRole("combobox", { name: "Action" }).selectOption(action);
  await form().getByRole("combobox", { name: "Products with" }).selectOption(by);
}

async function newShop(collections = COLLECTIONS) {
  const shop = await installShop(server, shopify, `conditions-page-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [LINEN, HAT, BELT].map((title, index) => ({ id: index + 1, title })),
    collections,
  });
  /** The page reads its list from the search index, which gets each change after the database. */
  const waitForIndex = (id: number, total: number) =>
    vi.waitFor(async () => expect((await shop.get(pathOf(id))).total).toBe(total), IN_TIME);
  for (const { id, productIds } of collections) await waitForIndex(id, productIds.length);
  const known = async () =>
    ((await (await shop.send("GET", "collections")).json()) as { total: number }).total;
  await vi.waitFor(async () => expect(await known()).toBe(collections.length), IN_TIME);
  const save = async (...rules: object[]) =>
    expect((await shop.send("PUT", "rules/draft", { rules })).status).toBe(200);
  const waitForRules = (...rules: object[]) =>
    vi.waitFor(async () => {
      const draft = await (await shop.send("GET", "rules/draft")).json();
      expect((draft as { rules: object[] }).rules).toEqual(rules);
    }, WAIT);
  async function removeCollection(id: number) {
    const { store } = shop.source;
    shop.source.store = {
      ...store,
      collections: store.collections.filter((one) => one.id !== id),
    };
    await server.sendWebhook(shop.domain, "collections/delete", { id });
    await vi.waitFor(async () => expect(await known()).toBe(collections.length - 1), IN_TIME);
    await waitForIndex(id, 0);
  }
  return { ...shop, save, waitForRules, removeCollection };
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await button(/^Sale/).click();
  await cards().getByRole("listitem").first().waitFor();
}

it("puts the products of a collection first, last or out of the list, by its name", async () => {
  const shop = await newShop();
  await open(shop);
  await waitForOrder(LINEN, HAT, BELT);
  await select("boost");
  await field().fill("season");
  await vi.waitFor(async () => expect(await found().getByRole("button").count()).toBe(1), WAIT);
  await found().getByRole("button", { name: "New season" }).click();
  await waitForOrder(BELT, LINEN, HAT);
  expect(await texts()).toEqual(["Boost products with Collection: New season"]);
  await cards().getByText("Boosted", { exact: true }).waitFor();
  await shop.waitForRules({ collections: [SALE], boost: [inside(NEW)] });

  // The next rule is frequently of the same type, and the old text is gone.
  expect(await field().inputValue()).toBe("");
  await select("hide");
  await found().getByRole("button", { name: "Hats" }).click();
  await waitForOrder(BELT, LINEN);
  // A person never sees an ID.
  expect(await page.locator("body").innerText()).not.toContain("gid:");

  await conditions()
    .getByRole("button", { name: "Remove: Hide products with Collection: Hats" })
    .click();
  await waitForOrder(BELT, LINEN, HAT);
  await page.reload();
  await button(/^Sale/).click();
  await waitForOrder(BELT, LINEN, HAT);
  expect(await texts()).toEqual(["Boost products with Collection: New season"]);
});

it("operates with the keyboard only, and in a plan for a sale", async () => {
  const shop = await newShop();
  await open(shop);
  await page.getByText("Plan a sale").click();
  await page.getByLabel("Start", { exact: true }).fill("2030-05-01T09:00");
  await page.getByLabel("End", { exact: true }).fill("2030-05-03T18:00");
  await button("Add the plan").click();
  await page.getByText("This plan has no rule yet").waitFor();
  await select("bury");
  await field().focus();
  await page.keyboard.type("linen");
  await form().getByText("No collection has this title.").waitFor();
  // Without a selected collection, the Enter key must not add a rule or load a different page.
  await page.keyboard.press("Enter");
  await field().fill("");
  await page.keyboard.type("hats");
  await vi.waitFor(async () => expect(await found().getByRole("button").count()).toBe(1), WAIT);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await waitForOrder(LINEN, BELT, HAT);
  const [rule] = ((await (await shop.send("GET", "rules/draft")).json()) as { rules: object[] })
    .rules;
  expect(rule).toMatchObject({ bury: [inside(gid("Collection", 3))], endsAt: expect.any(String) });
});

it("tells when a collection of a rule is not in the store, and what to do", async () => {
  const shop = await newShop();
  await shop.save({ collections: [SALE], boost: [inside(NEW)] });
  await open(shop);
  await waitForOrder(BELT, LINEN, HAT);
  expect(await page.getByText("not in your store").count()).toBe(0);

  await shop.removeCollection(2);
  await page.reload();
  await button(/^Sale/).click();
  await waitForOrder(LINEN, HAT, BELT);
  expect(await texts()).toEqual(["Boost products with Collection: a deleted collection"]);
  await conditions().getByText("This collection is not in your store").waitFor();
  expect(await page.locator("body").innerText()).not.toContain("gid:");
  await conditions()
    .getByRole("button", { name: /^Remove/ })
    .click();
  await vi.waitFor(async () => expect(await conditions().count()).toBe(0), WAIT);
});

it("tells about a collection that a person deletes after the selection, without a reload", async () => {
  const shop = await newShop();
  await open(shop);
  await select("boost");
  await found().getByRole("button", { name: "New season" }).click();
  await waitForOrder(BELT, LINEN, HAT);
  await shop.removeCollection(2);
  await select("bury");
  await found().getByRole("button", { name: "Hats" }).click();
  await conditions().getByText("This collection is not in your store").waitFor();
  expect(await texts()).toEqual([
    "Boost products with Collection: a deleted collection",
    "Bury products with Collection: Hats",
  ]);
});

it("tells how many collections of one part are missing, also for a viewer", async () => {
  const shop = await newShop();
  const others = Array.from({ length: 6 }, (_, id) => gid("Collection", 100 + id));
  await shop.save({ collections: [SALE], hide: [inside(NEW, ...others)] });
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const answer = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; isYou: boolean }[] };
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  const path = `/v1/people/${people.find(({ isYou }) => !isYou)?.id}`;
  expect((await server.asMerchant(shop.domain, path, init)).status).toBe(200);
  await open(shop, VIEWER);
  await waitForOrder(LINEN, HAT);
  expect((await texts())[0]).toMatch(
    /^Hide products with Collection: New season, a deleted collection.* and 2 more$/,
  );
  await conditions().getByText("6 of these collections are not in your store").waitFor();
  expect(await form().count()).toBe(0);
});

it("tells the name of the collection in the history", async () => {
  const shop = await newShop();
  const publish = async (...rules: object[]) => {
    const saved = await shop.send("PUT", "rules/draft", { rules });
    const { version } = (await saved.json()) as { version: number };
    expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  };
  await publish({ collections: [SALE], boost: [inside(NEW)] });
  await publish({ collections: [SALE], hide: [inside(gid("Collection", 99))] });
  await openInShopify(page, server, shop.domain);
  await page.getByRole("button", { name: "History", exact: true }).click();
  for (const version of [2, 1]) {
    const entry = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: `Version ${version}`, exact: true }),
    });
    await entry.getByText("Changes", { exact: true }).click();
  }
  const changes = async (version: number) => {
    const list = page.getByRole("list", { name: `Changes of version ${version}` });
    await list.waitFor();
    return list.getByRole("listitem").allTextContents();
  };
  expect(await changes(1)).toEqual(["Sale: Boost now has products with Collection: New season."]);
  expect(await changes(2)).toEqual([
    "Sale: Boost no longer has products with Collection: New season. Hide now has products with Collection: a deleted collection.",
  ]);
});
