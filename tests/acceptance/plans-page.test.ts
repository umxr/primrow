// UMA-309: a person plans the rule of a sale on the page for the lists, in a real browser.
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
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
const HOUR = 3_600_000;
const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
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
const choices = () => when().locator("option").allTextContents();
const isFocused = (one: Locator) => one.evaluate((element) => element === document.activeElement);
const field = (name: "Start" | "End") => page.getByLabel(name, { exact: true });

async function newShop(markets = [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }]) {
  const shop = await installShop(server, shopify, `plans-${++shops}.myshopify.com`, {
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
  const firstForShopper = async () => (await shop.get(PATH)).products[0]?.id;
  return { ...shop, draft, save, waitForRules, firstForShopper };
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await button(/^Summer/).click();
  await cards().first().waitFor();
}
const usual = { collections: [SUMMER], pin: [product(3)] };
const sale = { collections: [SUMMER], ...SALE, pin: [product(2)] };

it("plans a sale with the keyboard, and shows the list as it will be", async () => {
  const shop = await newShop();
  await shop.save(usual);
  await open(shop);
  await waitForOrder(BELT, LINEN, HAT);
  expect(await choices()).toEqual(["Always"]);
  await page.getByText("Plan a sale").focus();
  await page.keyboard.press("Enter");
  await field("Start").fill("2030-05-01T09:00");
  await field("End").fill("2030-05-03T18:00");
  await page.keyboard.press("Enter");
  await page.getByText("You see the list of 1 May 2030, 09:00").waitFor();
  expect(await isFocused(when())).toBe(true);
  // Nobody can save a rule without an action.
  const next = page.getByText("This plan has no rule yet, and Primrow saves it only with a rule");
  expect(await next.textContent()).toContain("Then click “Publish”.");
  expect((await shop.draft()).rules).toEqual([usual]);

  await ruleOf(HAT).selectOption("Pin");
  await next.waitFor({ state: "detached" });
  await waitForOrder(HAT, BELT, LINEN);
  // The first rule wins, so the products of the sale are before those of the usual rule.
  await shop.waitForRules(sale, usual);
  await vi.waitFor(async () => expect(await choices()).toEqual(["Always", SALE_NAME]), WAIT);

  await when().selectOption("Always");
  await waitForOrder(BELT, LINEN, HAT);
  await page.reload();
  await button(/^Summer/).click();
  await waitForOrder(BELT, LINEN, HAT);
  await when().selectOption(SALE_NAME);
  await waitForOrder(HAT, BELT, LINEN);
  expect(await ruleOf(HAT).inputValue()).toBe("pin");
});

it("gives the products of a plan to the shoppers when it operates now", async () => {
  const shop = await newShop();
  await shop.save(usual);
  await open(shop);
  await page.getByText("Plan a sale").click();
  const inTokyo = (ms: number) => new Date(Date.now() + 9 * HOUR + ms).toISOString().slice(0, 16);
  await field("Start").fill(inTokyo(-HOUR));
  await field("End").fill(inTokyo(HOUR));
  await button("Add the plan").click();
  await page.getByText("This plan has no rule yet").waitFor();
  await ruleOf(HAT).selectOption("Pin");
  await waitForOrder(HAT, BELT, LINEN);
  await button("Publish").click();
  await told("status", "Published");
  await vi.waitFor(async () => expect(await shop.firstForShopper()).toBe(product(2)), IN_TIME);
  expect((await choices())[1]).toMatch(/\(now\)$/);
});

it("changes the usual rule during a sale, and keeps the sale before it", async () => {
  const shop = await newShop();
  const now = { collections: [SUMMER], startsAt: fromNow(-HOUR), pin: [product(2)] };
  await shop.save(now, usual);
  await open(shop);
  await waitForOrder(HAT, BELT, LINEN);
  await page.getByText("also operates now").waitFor();
  // The person can select the plan, so it is not one of the rules that the page cannot change.
  expect(await page.getByText("You cannot change them").count()).toBe(0);
  // The card shows the usual rule, which the person changes here.
  expect(await ruleOf(HAT).inputValue()).toBe("");
  await ruleOf(LINEN).selectOption("Pin");
  await shop.waitForRules(now, { ...usual, pin: [product(3), product(1)] });
  await waitForOrder(HAT, BELT, LINEN);
  // Also when the store has no usual rule before.
  await shop.save(now);
  await page.reload();
  await button(/^Summer/).click();
  await waitForOrder(HAT, LINEN, BELT);
  await ruleOf(BELT).selectOption("Pin");
  await shop.waitForRules(now, usual);
  await waitForOrder(HAT, BELT, LINEN);
});

it("does not change a rule for one market, and keeps it before the rule for all markets", async () => {
  const shop = await newShop([
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["US"], currency: "USD", rate: 1 },
  ]);
  const forUs = { ...usual, markets: [gid("Market", 2)], pin: [product(2)] };
  await shop.save(forUs);
  await open(shop);
  await waitForOrder(LINEN, HAT, BELT);
  await ruleOf(BELT).selectOption("Pin");
  await shop.waitForRules(forUs, usual);
  await waitForOrder(BELT, LINEN, HAT);

  await page.getByRole("combobox", { name: "Market" }).selectOption(gid("Market", 2));
  await waitForOrder(HAT, BELT, LINEN);
  await page.getByText("Other rules also operate here, and you cannot change them").waitFor();
  // The card shows the rule for all markets, which the person changes here.
  expect(await ruleOf(HAT).inputValue()).toBe("");
  await ruleOf(LINEN).selectOption("Pin");
  await shop.waitForRules(forUs, { ...usual, pin: [product(3), product(1)] });
  await waitForOrder(HAT, BELT, LINEN);
});

it("puts a new sale before the usual rule, also when a rule for a different market is last", async () => {
  const shop = await newShop([
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["US"], currency: "USD", rate: 1 },
  ]);
  const forUs = { ...usual, markets: [gid("Market", 2)], pin: [product(1)] };
  await shop.save(usual, forUs);
  await open(shop);
  await page.getByText("Plan a sale").click();
  await field("Start").fill("2030-05-01T09:00");
  await field("End").fill("2030-05-03T18:00");
  await button("Add the plan").click();
  await page.getByText("This plan has no rule yet").waitFor();
  await ruleOf(HAT).selectOption("Pin");
  await shop.waitForRules(sale, usual, forUs);
  await waitForOrder(HAT, BELT, LINEN);
});

it("changes the times of a plan, and removes a plan", async () => {
  const shop = await newShop();
  await shop.save(sale, usual);
  await open(shop);
  await when().selectOption(SALE_NAME);
  await waitForOrder(HAT, BELT, LINEN);
  await page.getByText("Change the times").click();
  expect(await field("Start").inputValue()).toBe("2030-05-01T09:00");
  await field("End").fill("2030-05-01T09:00");
  await button("Save the times").click();
  await told("alert", "after the start");
  await field("End").fill("2030-05-04T18:00");
  await button("Save the times").click();
  await shop.waitForRules({ ...sale, endsAt: "2030-05-04T09:00:00.000Z" }, usual);
  await vi.waitFor(
    async () => expect(await choices()).toEqual(["Always", SALE_NAME.replace("3 May", "4 May")]),
    WAIT,
  );
  expect(await page.getByRole("alert").count()).toBe(0);
  await waitForOrder(HAT, BELT, LINEN);

  // The end of a double click and a held key are not a decision.
  await button("Remove the plan").click();
  await button("Confirm: remove the plan").dispatchEvent("click", { detail: 2 });
  await button("Keep the plan").click();
  expect(await isFocused(button("Remove the plan"))).toBe(true);
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await button("Keep the plan").click();
  await button("Remove the plan").click();
  await button("Confirm: remove the plan").click();
  await shop.waitForRules(usual);
  await waitForOrder(BELT, LINEN, HAT);
  expect(await choices()).toEqual(["Always"]);
  expect(await isFocused(when())).toBe(true);
});

it("shows a plan that ended, and one that a program made for more lists", async () => {
  const shop = await newShop();
  const ended = { collections: [SUMMER], endsAt: "2020-05-01T00:00:00Z", pin: [product(2)] };
  const both = {
    name: "Holiday",
    collections: [SUMMER],
    queries: ["hat"],
    ...SALE,
    pin: [product(3)],
  };
  await shop.save(ended, both);
  await open(shop);
  await waitForOrder(LINEN, HAT, BELT);
  // The page cannot change a rule for more lists, so it is not a choice.
  expect(await choices()).toEqual(["Always", "until 1 May 2020, 09:00 (ended)"]);
  await when().selectOption({ index: 1 });
  await waitForOrder(HAT, LINEN, BELT);
});

it("does not show the usual list under the name of a plan when the list of the plan does not come", async () => {
  const shop = await newShop();
  await shop.save(sale, usual);
  await open(shop);
  await page.route("**/v1/preview/**", (route) => route.fulfill({ status: 503, body: "{}" }));
  await when().selectOption(SALE_NAME);
  await page.getByRole("alert").waitFor();
  expect(await cards().count()).toBe(0);
  await page.unroute("**/v1/preview/**");
  await button(/^Summer/).click();
  await waitForOrder(BELT, LINEN, HAT);
});

it("keeps the focus on the time when an alert about a lost change is on the page", async () => {
  const shop = await newShop();
  await shop.save(sale, usual);
  await open(shop);
  await waitForOrder(BELT, LINEN, HAT);
  const loseChange = async () => {
    await shop.save(sale, usual);
    await ruleOf(HAT).selectOption("Pin");
    await told("alert", "your last changes are not saved");
  };
  const selectWithKeyboard = async (name: string) => {
    await when().focus();
    await when().selectOption(name);
    await page.getByRole("alert").waitFor({ state: "detached" });
    expect(await isFocused(when())).toBe(true);
  };
  await loseChange();
  await selectWithKeyboard(SALE_NAME);
  await waitForOrder(HAT, BELT, LINEN);
  await when().selectOption("Always");
  await waitForOrder(BELT, LINEN, HAT);
  await loseChange();
  await button("Publish").click();
  await told("status", "Published");
  await selectWithKeyboard(SALE_NAME);
  await waitForOrder(HAT, BELT, LINEN);
});

it("lets a viewer look at the plans on a phone, and change nothing", async () => {
  const shop = await newShop();
  await shop.save(sale, usual);
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const answer = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; isYou: boolean }[] };
  const viewer = people.find(({ isYou }) => !isYou);
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  const changed = await server.asMerchant(shop.domain, `/v1/people/${viewer?.id}`, init);
  expect(changed.status).toBe(200);
  await page.setViewportSize({ width: 320, height: 640 });
  await open(shop, VIEWER);
  await when().waitFor();
  expect(await page.getByText("Plan a sale").count()).toBe(0);
  await when().selectOption(SALE_NAME);
  await waitForOrder(HAT, BELT, LINEN);
  for (const name of ["Change the times", "Remove the plan"]) {
    expect(await page.getByText(name).count(), name).toBe(0);
  }
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(320);
});

it("operates on a phone", async () => {
  const shop = await newShop();
  await shop.save(sale, usual);
  await page.setViewportSize({ width: 320, height: 640 });
  await open(shop);
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  await page.getByText("Plan a sale").click();
  await field("End").waitFor();
  expect(await width()).toBeLessThanOrEqual(320);
  await when().selectOption(SALE_NAME);
  await page.getByText("Change the times").click();
  await field("End").waitFor();
  expect(await width()).toBeLessThanOrEqual(320);
});

it("keeps a sale before the usual rule, also behind a rule for more lists", async () => {
  const shop = await newShop();
  const holiday = {
    name: "Holiday",
    collections: [SUMMER],
    queries: ["hat"],
    endsAt: fromNow(HOUR),
    boost: [{ products: [product(1)] }],
  };
  await shop.save(holiday, sale, usual);
  await open(shop);
  await waitForOrder(BELT, LINEN, HAT);
  await ruleOf(HAT).selectOption("Pin");
  await shop.waitForRules(holiday, sale, { ...usual, pin: [product(3), product(2)] });
  await when().selectOption(SALE_NAME);
  await waitForOrder(HAT, BELT, LINEN);
  // The usual rule operates in the sale too, and the person can select it.
  expect(await page.getByText("You cannot change them").count()).toBe(0);
});

it("changes and removes a new plan before the page has its new list", async () => {
  const shop = await newShop();
  await shop.save(usual);
  await open(shop);
  await waitForOrder(BELT, LINEN, HAT);
  let isSlow = false;
  await page.route("**/v1/preview/**", async (route) => {
    if (isSlow) await sleep(1000);
    await route.continue();
  });
  const plan = async () => {
    isSlow = false;
    await page.getByText("Plan a sale").click();
    await field("Start").fill("2030-05-01T09:00");
    await field("End").fill("2030-05-03T18:00");
    await button("Add the plan").click();
    await page.getByText("This plan has no rule yet").waitFor();
    isSlow = true;
    await ruleOf(HAT).selectOption("Pin");
  };
  await plan();
  await page.getByText("Change the times").click();
  await field("End").fill("2030-05-04T18:00");
  await button("Save the times").click();
  expect(await isFocused(when())).toBe(true);
  await shop.waitForRules({ ...sale, endsAt: "2030-05-04T09:00:00.000Z" }, usual);
  await waitForOrder(HAT, BELT, LINEN);
  await when().selectOption("Always");
  await waitForOrder(BELT, LINEN, HAT);

  await shop.save(usual);
  await page.reload();
  await button(/^Summer/).click();
  await waitForOrder(BELT, LINEN, HAT);
  await plan();
  await button("Remove the plan").click();
  await button("Confirm: remove the plan").click();
  // The new list comes after the last change.
  await vi.waitFor(async () => expect(await choices()).toEqual(["Always"]), WAIT);
  await waitForOrder(BELT, LINEN, HAT);
  expect((await shop.draft()).rules).toEqual([usual]);
});

it("removes a plan without a rule at once, and saves nothing", async () => {
  const shop = await newShop();
  await shop.save(usual);
  const { version } = await shop.draft();
  await open(shop);
  await page.getByText("Plan a sale").click();
  await field("Start").fill("2030-05-01T09:00");
  await field("End").fill("2030-05-03T18:00");
  await button("Add the plan").click();
  await page.getByText("This plan has no rule yet").waitFor();
  await button("Remove the plan").click();
  await vi.waitFor(async () => expect(await choices()).toEqual(["Always"]), WAIT);
  await waitForOrder(BELT, LINEN, HAT);
  expect((await shop.draft()).version).toBe(version);
});

it("changes only the time that the person changed, and gives no plan the times of a different one", async () => {
  const shop = await newShop();
  const first = { ...sale, endsAt: "2030-05-03T08:59:59Z" };
  const second = { ...sale, startsAt: "2030-06-01T00:00:00Z", endsAt: "2030-06-02T00:00:00Z" };
  const open3 = { collections: [SUMMER], startsAt: "2030-07-01T00:00:00Z", pin: [product(2)] };
  await shop.save(first, second, open3, usual);
  await open(shop);
  const names = await choices();
  // Two plans can be different only in the seconds.
  expect(names[1]).toBe("1 May 2030, 09:00 to 3 May 2030, 17:59:59");
  await when().selectOption({ index: 1 });
  await page.getByText("You see the list of 1 May 2030").waitFor();
  await page.getByText("Change the times").click();
  await field("Start").fill("2030-05-02T09:00");
  await button("Save the times").click();
  const moved = { ...first, startsAt: "2030-05-02T00:00:00.000Z" };
  await shop.waitForRules(moved, second, open3, usual);

  await when().selectOption({ index: 2 });
  await page.getByText("You see the list of 1 Jun 2030").waitFor();
  await page.getByText("Change the times").click();
  expect(await field("Start").inputValue()).toBe("2030-06-01T09:00");
  await field("Start").fill("2030-05-02T09:00");
  await field("End").fill("2030-05-03T17:59");
  await button("Save the times").click();
  await shop.waitForRules(
    moved,
    { ...second, startsAt: "2030-05-02T00:00:00.000Z", endsAt: "2030-05-03T08:59:00.000Z" },
    open3,
    usual,
  );

  // A plan without an end can stay without one.
  await when().selectOption({ index: 3 });
  await page.getByText("You see the list of 1 Jul 2030").waitFor();
  await page.getByText("Change the times").click();
  await field("Start").fill("2030-05-01T09:00");
  await button("Save the times").click();
  await vi.waitFor(
    async () =>
      expect((await shop.draft()).rules[2]).toEqual({ ...open3, startsAt: SALE.startsAt }),
    WAIT,
  );
});

it("refuses the times of a different plan", async () => {
  const shop = await newShop();
  const second = { ...sale, startsAt: "2030-06-01T00:00:00Z", endsAt: "2030-06-02T00:00:00Z" };
  await shop.save(sale, second);
  await open(shop);
  await when().selectOption({ index: 2 });
  await page.getByText("You see the list of 1 Jun 2030").waitFor();
  await page.getByText("Change the times").click();
  await field("Start").fill("2030-05-01T09:00");
  await field("End").fill("2030-05-03T18:00");
  await button("Save the times").click();
  await told("alert", "a different plan");
  expect((await shop.draft()).rules).toEqual([sale, second]);
});

it("shows the list of a search text at the time of its plan", async () => {
  const shop = await newShop();
  const text = { queries: ["hat"], ...SALE, pin: [product(3)] };
  await shop.save(text);
  await open(shop);
  await page.getByLabel("Search text").fill("hat");
  await button("Show").click();
  await waitForOrder(HAT);
  await when().selectOption(SALE_NAME);
  await waitForOrder(BELT, HAT);
});

it("shows a plan that operates now as the list of now", async () => {
  const shop = await newShop();
  const now = { collections: [SUMMER], startsAt: fromNow(-HOUR), pin: [product(2)] };
  await shop.save(now, usual);
  await open(shop);
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await when().selectOption({ index: 1 });
  await vi.waitFor(async () => expect(await ruleOf(HAT).inputValue()).toBe("pin"), WAIT);
  expect(asked.filter((url) => new URL(url).searchParams.has("at"))).toEqual([]);
  expect(await page.getByText("also operates now").count()).toBe(0);
  expect(await page.getByText("You see the list of").count()).toBe(0);
});

it("keeps the market that the person selected directly before the time", async () => {
  const shop = await newShop([
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["US"], currency: "USD", rate: 2 },
  ]);
  await shop.save(sale, usual);
  await open(shop);
  await page.route("**/v1/preview/**", async (route) => {
    await sleep(500);
    await route.continue();
  });
  await page.getByLabel("Market").selectOption({ index: 1 });
  await when().selectOption(SALE_NAME);
  await waitForOrder(HAT, BELT, LINEN);
  expect(await cards().first().textContent()).toContain("$");
});
