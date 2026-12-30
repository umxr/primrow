// UMA-324: a person makes a rule for the shoppers of one market, in a real browser.
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const WAIT = { timeout: 5000 };
/** Shoppers get a published change in less than 10 seconds. */
const IN_TIME = { timeout: 15_000, interval: 200 };
const VIEWER = "2";
const SUMMER = gid("Collection", 1);
const PATH = `collections/${encodeURIComponent(SUMMER)}/products`;
const product = (id: number) => gid("Product", id);
const [LINEN, HAT, BELT] = ["Linen shirt", "Hat", "Belt"];
const [UK, US] = [gid("Market", 1), gid("Market", 2)];
/** 9 and 18 o'clock in Tokyo, where this browser is. */
const SALE = { startsAt: "2030-05-01T00:00:00.000Z", endsAt: "2030-05-03T09:00:00.000Z" };
const SALE_NAME = "1 May 2030, 09:00 to 3 May 2030, 18:00";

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
  context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    timezoneId: "Asia/Tokyo",
  });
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
const told = (role: "alert" | "status", text: string | RegExp) =>
  page.getByRole(role).filter({ hasText: text }).waitFor();
const cards = () => page.getByRole("list", { name: "Products" }).getByRole("listitem");
const ruleOf = (title: string) => page.getByRole("combobox", { name: `Rule for ${title}` });
const waitForOrder = (...expected: string[]) =>
  vi.waitFor(
    async () => expect(await cards().getByRole("heading").allTextContents()).toEqual(expected),
    WAIT,
  );
const when = () => page.getByRole("combobox", { name: "Time of the rule" });
const who = () => page.getByRole("combobox", { name: "Who gets the rule" });
const market = () => page.getByRole("combobox", { name: "Market" });
const choicesOf = (field: ReturnType<typeof who>) => field.locator("option").allTextContents();
const field = (name: "Start" | "End") => page.getByLabel(name, { exact: true });

const MARKETS = [
  { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
  { id: 2, countries: ["US"], currency: "USD", rate: 1 },
];
async function newShop(markets = MARKETS) {
  const shop = await installShop(server, shopify, `markets-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets,
    definitions: [],
    products: [LINEN, HAT, BELT].map((title, index) => ({ id: index + 1, title })),
    collections: [{ id: 1, title: "Summer", productIds: [1, 2, 3] }],
  });
  await vi.waitFor(async () => expect((await shop.get(PATH)).total).toBe(3), IN_TIME);
  const draft = async () =>
    (await (await shop.send("GET", "rules/draft")).json()) as {
      version: number;
      rules: object[];
    };
  const save = async (...rules: object[]) =>
    expect((await shop.send("PUT", "rules/draft", { rules })).status).toBe(200);
  const waitForRules = (...rules: object[]) =>
    vi.waitFor(async () => expect((await draft()).rules).toEqual(rules), WAIT);
  const firstIn = async (market: string) => (await shop.get(PATH, { market })).products[0]?.id;
  return { ...shop, draft, save, waitForRules, firstIn };
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await button(/^Summer/).click();
  await cards().first().waitFor();
}
const usual = { collections: [SUMMER], pin: [product(3)] };
const forUk = { collections: [SUMMER], markets: [UK], pin: [product(2)] };

it("makes a rule for one market, and shoppers of a different market do not get it", async () => {
  const shop = await newShop();
  await shop.save(usual);
  await open(shop);
  await waitForOrder(BELT, LINEN, HAT);
  expect(await choicesOf(who())).toEqual(["All markets", "Only GBP: GB"]);
  await who().selectOption("Only GBP: GB");
  await page.getByText("There is no rule for only this market yet").waitFor();
  await page.getByText("also get the rule for all markets").waitFor();
  await page.getByText("Then it does not get this rule").waitFor();
  // The card shows the rule for this market, and not the one for all markets.
  expect(await ruleOf(BELT).inputValue()).toBe("");
  expect((await shop.draft()).rules).toEqual([usual]);

  await ruleOf(HAT).selectOption("Pin");
  await waitForOrder(HAT, BELT, LINEN);
  // The first rule wins, so the products of this market are before those for all markets.
  await shop.waitForRules(forUk, usual);
  await page.getByText("There is no rule for only this market yet").waitFor({ state: "detached" });
  await market().selectOption("USD: US");
  await waitForOrder(BELT, LINEN, HAT);
  expect(await choicesOf(who())).toEqual(["All markets", "Only USD: US"]);

  await button("Publish").click();
  await told("status", "Published");
  await vi.waitFor(async () => expect(await shop.firstIn(UK)).toBe(product(2)), IN_TIME);
  expect(await shop.firstIn(US)).toBe(product(3));
});

it("finds the rule of a market again, and changes only this one", async () => {
  const shop = await newShop();
  await shop.save(forUk, usual);
  await open(shop);
  await waitForOrder(HAT, BELT, LINEN);
  await page.getByText("The rule for only this market also operates here").waitFor();
  // The person can select it, so it is not one of the rules that the page cannot change.
  expect(await page.getByText("you cannot change them").count()).toBe(0);
  expect(await ruleOf(HAT).inputValue()).toBe("");
  await ruleOf(LINEN).selectOption("Pin");
  await shop.waitForRules(forUk, { ...usual, pin: [product(3), product(1)] });

  await who().selectOption("Only GBP: GB");
  await vi.waitFor(async () => expect(await ruleOf(HAT).inputValue()).toBe("pin"), WAIT);
  expect(await ruleOf(LINEN).inputValue()).toBe("");
  // Without an action, the rule goes away, and the one for all markets stays.
  await ruleOf(HAT).selectOption("No rule");
  await shop.waitForRules({ ...usual, pin: [product(3), product(1)] });
  await waitForOrder(BELT, LINEN, HAT);
  await page.getByText("There is no rule for only this market yet").waitFor();
});

it("does not keep the list of the other rule when the read after the choice fails", async () => {
  const shop = await newShop();
  await shop.save(forUk, usual);
  await open(shop);
  await page.route(/preview/, (route) => route.fulfill({ status: 500, json: { error: "Broken" } }));
  await who().selectOption("Only GBP: GB");
  await told("alert", "Broken");
  // A click on a card of the old list would change the rule for all markets.
  expect(await cards().count()).toBe(0);
});

it("plans a sale for one market", async () => {
  const shop = await newShop();
  const saleForAll = { ...usual, ...SALE, pin: [product(1)] };
  await shop.save(saleForAll, forUk, usual);
  await open(shop);
  expect(await choicesOf(when())).toEqual(["Always", SALE_NAME]);
  await who().selectOption("Only GBP: GB");
  // A plan for all markets is not a plan of this market.
  await vi.waitFor(async () => expect(await choicesOf(when())).toEqual(["Always"]), WAIT);
  await page.getByText("Plan a sale").click();
  await field("Start").fill("2030-05-01T09:00");
  await field("End").fill("2030-05-03T18:00");
  await button("Add the plan").click();
  await page.getByText("This plan has no rule yet").waitFor();
  await waitForOrder(LINEN, HAT, BELT);
  await ruleOf(BELT).selectOption("Pin");
  await waitForOrder(BELT, LINEN, HAT);
  const sale = { ...forUk, ...SALE, pin: [product(3)] };
  await shop.waitForRules(sale, saleForAll, forUk, usual);

  await button("Remove the plan").click();
  await button("Confirm: remove the plan").click();
  await shop.waitForRules(saleForAll, forUk, usual);
  await vi.waitFor(async () => expect(await choicesOf(when())).toEqual(["Always"]), WAIT);
  expect(await who().locator("option:checked").textContent()).toBe("Only GBP: GB");
});

it("asks again before it removes the plan of a different rule with the same times", async () => {
  const shop = await newShop();
  const sales = [
    { ...forUk, ...SALE },
    { ...forUk, ...SALE, markets: [US] },
    { ...usual, ...SALE },
  ];
  await shop.save(...sales, usual);
  await open(shop);
  await who().selectOption("Only GBP: GB");
  await when().selectOption(SALE_NAME);
  await waitForOrder(HAT, BELT, LINEN);
  await page.getByText("Change the times").click();
  await field("End").fill("2030-06-01T18:00");
  await button(/^Remove the plan/).click();
  await button("Confirm: remove the plan").waitFor();

  // The person did not confirm it for these two.
  await market().selectOption("USD: US");
  await button(/^Remove the plan/).waitFor();
  await button(/^Remove the plan/).click();
  await button("Confirm: remove the plan").waitFor();
  await who().selectOption("All markets");
  await button(/^Remove the plan/).waitFor();
  await page.getByText("Change the times").click();
  expect(await field("End").inputValue()).toBe("2030-05-03T18:00");
  expect((await shop.draft()).rules).toEqual([...sales, usual]);
});

it("shows a rule for two markets, but does not change it", async () => {
  const shop = await newShop();
  await shop.save({ ...forUk, name: "Two markets", markets: [UK, US] }, usual);
  await open(shop);
  await waitForOrder(HAT, BELT, LINEN);
  await page.getByText(/you cannot change them on this page: Two markets/).waitFor();
  await who().selectOption("Only GBP: GB");
  await page.getByText("There is no rule for only this market yet").waitFor();
  await page.getByText(/you cannot change them on this page: Two markets/).waitFor();
});

it("does not ask for a market when the store has only one", async () => {
  const shop = await newShop(MARKETS.slice(0, 1));
  await open(shop);
  await when().waitFor();
  expect(await who().count()).toBe(0);
  // After the merchant removed the other markets in Shopify, a person must find the old rule.
  await shop.save(forUk);
  await page.reload();
  await button(/^Summer/).click();
  await who().selectOption("Only GBP: GB");
  await vi.waitFor(async () => expect(await ruleOf(HAT).inputValue()).toBe("pin"), WAIT);
});

it("keeps the choice of the market when the person also selects a plan before the list comes", async () => {
  const shop = await newShop();
  await shop.save({ ...usual, ...SALE }, forUk, usual);
  await open(shop);
  let release = () => {};
  const isReleased = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/preview/, async (route) => {
    await isReleased;
    await route.continue();
  });
  await who().selectOption("Only GBP: GB");
  await when().selectOption(SALE_NAME);
  release();
  await page.getByText("This plan has no rule yet").waitFor();
  expect(await who().locator("option:checked").textContent()).toBe("Only GBP: GB");
  expect(await when().locator("option:checked").textContent()).toBe(SALE_NAME);
});

it("shows the rule of a market to a person who only reads", async () => {
  const shop = await newShop();
  await shop.save({ ...usual, ...SALE }, forUk, usual);
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const answer = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; isYou: boolean }[] };
  const viewer = people.find(({ isYou }) => !isYou);
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  const changed = await server.asMerchant(shop.domain, `/v1/people/${viewer?.id}`, init);
  expect(changed.status).toBe(200);
  await page.setViewportSize({ width: 320, height: 640 });
  await open(shop, VIEWER);
  await who().selectOption("Only GBP: GB");
  await page.getByText("also get the rule for all markets").waitFor();
  await waitForOrder(HAT, BELT, LINEN);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(320);
  // This person has no button to publish, and no field to pin a product.
  await market().selectOption("USD: US");
  const advice = page.getByText("click “Publish”");
  await page.getByText("There is no rule for only this market yet").waitFor();
  expect(await advice.count()).toBe(0);
  await who().selectOption("All markets");
  await when().selectOption(SALE_NAME);
  await who().selectOption("Only USD: US");
  await page.getByText("This plan has no rule yet").waitFor();
  expect(await advice.count()).toBe(0);
});

it("names the market in the history", async () => {
  const shop = await newShop();
  await shop.save(forUk, { ...forUk, markets: [gid("Market", 9)] });
  const { version } = await shop.draft();
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  await openInShopify(page, server, shop.domain);
  await button("History").click();
  await page.getByText("Changes", { exact: true }).click();
  await page.getByText("Summer (only GBP: GB): Pin has 1 more product.").waitFor();
  await page.getByText("Summer (only a deleted market): Pin has 1 more product.").waitFor();
});
