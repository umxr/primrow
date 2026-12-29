// UMA-316: the app shows what the shoppers search, with the same numbers as the API.
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { avoidMidnight } from "./midnight.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const WAIT = { timeout: 5000 };
const VIEWER = "2";
const [BRITAIN, FRANCE] = [gid("Market", 1), gid("Market", 2)];

let database: TestDatabase;
let shopify: FalseShopify;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  [browser, database, shopify, pages] = await Promise.all([
    startBrowser(),
    startPostgres(),
    startFalseShopify(),
    buildPages(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, undefined, {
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
  // The days of the report are in UTC, and the merchant is not.
  const timezoneId = "America/Los_Angeles";
  context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId });
  // This server has no search engine, and the page tells it on each view.
  await context.route("**/readyz", (route) =>
    route.fulfill({ json: { ready: true, dependencies: { database: "up", search: "up" } } }),
  );
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

/** Writes the totals of a day, so that the test knows each number of the page. */
interface Total {
  daysAgo: number;
  text: string;
  market?: string;
  /** Searches, without results, partial, suggestions, clicked, carted, ordered. */
  numbers: [number, number, number, number, number, number, number];
  revenue?: string;
}
async function newShop(totals: Total[], isWithMarkets = true) {
  const shop = await installShop(server, shopify, `numbers-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: isWithMarkets
      ? [
          { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
          { id: 2, countries: ["FR"], currency: "EUR", rate: 1.2 },
        ]
      : [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: "Shirt" }],
    collections: [],
  });
  const store = `(select store_id from shopify_shop where domain = '${shop.domain}')`;
  for (const { daysAgo, text, market = BRITAIN, numbers, revenue } of totals) {
    const day = `(now() at time zone 'UTC')::date - ${daysAgo}`;
    const place = `${store}, ${day}, '${market}', '${text}'`;
    await database.run(`insert into search_total values (${place}, ${numbers.join(", ")})`);
    if (!revenue) continue;
    const currency = market === FRANCE ? "EUR" : "GBP";
    await database.run(`insert into search_revenue values (${place}, '${currency}', ${revenue})`);
  }
  await vi.waitFor(
    async () => {
      const answer = await shop.send("GET", "store");
      expect(((await answer.json()) as { markets: object[] }).markets).toHaveLength(
        isWithMarkets ? 2 : 1,
      );
    },
    { timeout: 15_000, interval: 200 },
  );
  return shop;
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await page.getByRole("heading", { name: "Reports", exact: true }).waitFor();
}
const facts = async () => {
  const names = await page.locator("dl.tiles dt").allTextContents();
  const values = await page.locator("dl.tiles dd").allInnerTexts();
  return Object.fromEntries(names.map((name, at) => [name, values[at]?.replace(/\s+/g, " ")]));
};
const waitForFacts = (expected: Record<string, string>) =>
  vi.waitFor(async () => expect(await facts()).toMatchObject(expected), WAIT);
const rows = async (name: string) => {
  const table = page.getByRole("table", { name });
  const all = await table.locator("tbody tr").all();
  return Promise.all(all.map((row) => row.locator("th, td").allInnerTexts()));
};

const TOTALS: Total[] = [
  { daysAgo: 1, text: "linen", numbers: [1200, 0, 0, 0, 600, 300, 60], revenue: "2400.50" },
  { daysAgo: 2, text: "snowbord", numbers: [30, 30, 0, 0, 0, 0, 0] },
  { daysAgo: 2, text: "red snowbord", numbers: [10, 0, 10, 0, 1, 0, 0] },
  { daysAgo: 2, text: "", numbers: [5, 5, 0, 0, 0, 0, 0] },
  { daysAgo: 2, text: "lin", numbers: [0, 0, 0, 40, 0, 0, 0], revenue: "10" },
  { daysAgo: 3, text: "lin", market: FRANCE, numbers: [15, 0, 0, 0, 3, 0, 0], revenue: "99.9" },
  { daysAgo: 60, text: "old", numbers: [100, 100, 0, 0, 0, 0, 0] },
];

it("shows the numbers of the last 30 days, each day and each text", async () => {
  await open(await newShop(TOTALS));
  await waitForFacts({
    Searches: "1,260",
    "Without results": "35",
    "Click rate": "47.9%",
    "Cart rate": "23.8%",
    "Order rate": "4.8%",
    Revenue: "€99.90 £2,410.50",
  });
  expect(await rows("Most frequent texts")).toEqual([
    ["linen", "1,200", "0", "50%", "25%", "5%", "£2,400.50"],
    ["snowbord", "30", "30", "0%", "0%", "0%", ""],
    ["lin", "15", "0", "20%", "0%", "0%", "€99.90\n£10.00"],
    ["red snowbord", "10", "0", "10%", "0%", "0%", ""],
  ]);
  await page.getByText("Each day as a table").click();
  const days = await rows("Searches of each day");
  expect(days).toHaveLength(30);
  // The newest day is first.
  expect(days.slice(0, 4).map((day) => day.slice(1, 3))).toEqual([
    ["0", "0"],
    ["1,200", "0"],
    ["45", "35"],
    ["15", "0"],
  ]);

  // A person can point at a day in the chart.
  const chart = page.getByRole("img", { name: /^Searches of each day/ });
  const columns = chart.locator("[data-day]");
  expect(await columns.count()).toBe(30);
  await columns.nth(28).hover();
  await page.getByText(/^\d+ \w+ \d{4}: 1,200 searches, 0 without results$/).waitFor();
  const height = async (at: number) =>
    (await columns.nth(at).locator("i").boundingBox())?.height ?? 0;
  expect(await height(28)).toBeGreaterThan(80);
  expect(await height(27)).toBeGreaterThan(1);
  expect(await height(27)).toBeLessThan(await height(28));
  expect(await height(29)).toBe(0);
});

it("selects the time, the market and the texts without results", async () => {
  await open(await newShop(TOTALS));
  await waitForFacts({ Searches: "1,260" });
  await page.getByLabel("Time").selectOption({ label: "Last 90 days" });
  await waitForFacts({ Searches: "1,360", "Without results": "135" });
  expect(await page.locator("[data-day]").count()).toBe(90);
  await page.getByRole("combobox", { name: "Texts" }).selectOption({ label: "Without results" });
  await vi.waitFor(async () => {
    const all = await rows("Most frequent texts without results");
    expect(all.map(([text]) => text)).toEqual(["old", "snowbord"]);
  }, WAIT);
  await page.getByLabel("Market").selectOption({ label: "EUR: FR" });
  await waitForFacts({ Searches: "15", Revenue: "€99.90" });
  await page.getByText("No text of these days was without results.").waitFor();
  await page.getByRole("combobox", { name: "Texts" }).selectOption({ label: "All" });
  await vi.waitFor(async () => expect(await rows("Most frequent texts")).toHaveLength(1), WAIT);
  await page.getByLabel("Time").selectOption({ label: "Last 7 days" });
  await vi.waitFor(async () => expect(await page.locator("[data-day]").count()).toBe(7), WAIT);
});

const utcDay = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * 86_400_000).toLocaleDateString("en-GB", {
    ...{ dateStyle: "medium", timeZone: "UTC" },
  });

it("names the days in UTC", async () => {
  await open(await newShop(TOTALS));
  await waitForFacts({ Searches: "1,260" });
  await page.getByText("Each day as a table").click();
  const days = await rows("Searches of each day");
  expect(days.map(([day]) => day)).toEqual(Array.from({ length: 30 }, (_, at) => utcDay(at)));
  expect(await page.locator(".ends").innerText()).toMatch(
    new RegExp(`^${utcDay(29)}\\s+${utcDay(0)}$`),
  );
});

it("shows only the names and the numbers of the newest selection", async () => {
  await open(await newShop(TOTALS));
  await waitForFacts({ Searches: "1,260" });
  const waiting: (() => void)[] = [];
  await page.route("**/v1/reports/**", async (route) => {
    if (!route.request().url().includes("only=")) return route.continue();
    await new Promise<void>((resolve) => waiting.push(resolve));
    // The page does not wait for an old answer.
    await route.continue().catch(() => {});
  });
  const texts = page.getByRole("combobox", { name: "Texts" });
  await texts.selectOption({ label: "Without results" });
  await expect.poll(() => waiting.length, WAIT).toBe(1);
  await page.getByText("Reading the numbers…").waitFor();
  expect(await page.getByRole("heading", { name: "Texts without results" }).count()).toBe(0);
  expect(await rows("Most frequent texts")).toHaveLength(4);

  await page.getByLabel("Time").selectOption({ label: "Last 90 days" });
  await expect.poll(() => waiting.length, WAIT).toBe(2);
  waiting[1]?.();
  await waitForFacts({ Searches: "1,360" });
  await page.getByRole("heading", { name: "Texts without results" }).waitFor();
  waiting[0]?.();
  await page.waitForTimeout(500);
  expect(await facts()).toMatchObject({ Searches: "1,360" });
  expect(await page.getByText("Reading the numbers…").count()).toBe(0);
});

it("tells about texts that Primrow did not keep, and about suggestions", async () => {
  await open(
    await newShop([
      { daysAgo: 1, text: "", numbers: [4, 4, 0, 0, 0, 0, 0] },
      { daysAgo: 1, text: "lin", numbers: [0, 0, 0, 7, 0, 0, 0], revenue: "1234567890" },
    ]),
  );
  await waitForFacts({ Searches: "4", "Without results": "4", "Cart rate": "0%" });
  await page.getByText("A text with 0 searches is a suggestion").waitFor();
  await page.getByRole("combobox", { name: "Texts" }).selectOption({ label: "Without results" });
  await page.getByText("Primrow did not keep the texts of 4 searches").waitFor();
  expect(await page.getByText("No text of these days").count()).toBe(0);
  // A large amount stays in its card.
  const tiles = page.locator("dl.tiles > div");
  for (const tile of await tiles.all()) {
    expect(await tile.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
  }
});

it("does not call it empty when the shoppers only opened suggestions", async () => {
  await open(await newShop([{ daysAgo: 1, text: "lin", numbers: [0, 0, 0, 7, 0, 0, 0] }]));
  await waitForFacts({ Searches: "0", "Click rate": "–" });
  expect(await page.getByText("There are no searches").count()).toBe(0);
});

it("tells which days are not complete", { timeout: 120_000 }, async () => {
  await avoidMidnight(60_000);
  const shop = await newShop([
    ...TOTALS,
    { daysAgo: 0, text: "hat", numbers: [1, 0, 0, 0, 0, 0, 0] },
  ]);
  await open(shop);
  await waitForFacts({ Searches: "1,261" });
  const note = page.getByText("did not count all");
  expect(await note.count()).toBe(0);

  const refuse = (daysAgo: number, isFull = true) =>
    database.run(
      `insert into event_day select store_id, (now() at time zone 'UTC')::date - ${daysAgo}, 9, ${isFull}
       from shopify_shop where domain = '${shop.domain}'`,
    );
  await refuse(1);
  await refuse(2, false);
  await refuse(40);
  await page.getByLabel("Time").selectOption({ label: "Last 7 days" });
  await note.waitFor();
  expect(await note.innerText()).toContain(utcDay(1));
  expect(await note.innerText()).not.toContain(utcDay(2));
  await page.getByText("Each day as a table").click();
  const days = await rows("Searches of each day");
  expect(days.slice(0, 3).map(([day]) => day)).toEqual([
    utcDay(0),
    `${utcDay(1)} (not complete)`,
    utcDay(2),
  ]);
  await page.locator("[data-day]").nth(5).hover();
  await page.getByText(/1,200 searches, 0 without results, not complete$/).waitFor();

  for (const daysAgo of [0, 3, 4]) await refuse(daysAgo);
  await page.getByLabel("Time").selectOption({ label: "Last 90 days" });
  await vi.waitFor(async () => expect(await note.innerText()).toContain("5 days"), WAIT);
  expect(await note.innerText()).toContain(utcDay(0));
});

it("tells the reason when there are no numbers, and shows an error", async () => {
  const shop = await newShop([], false);
  // A person who can only read sees the reports too.
  shop.source.staff[VIEWER] = {
    ...{ first_name: "Vic", last_name: "Example", email: "vic@example.com" },
    ...{ email_verified: true, account_owner: false },
  };
  // The list of the first steps has pictures, and its own test.
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  await server.asMerchant(shop.domain, "/shopify/first-steps", { method: "DELETE" }, VIEWER);
  await open(shop, VIEWER);
  await page.getByText("There are no searches in these days.").waitFor();
  await page.getByText("only the shoppers who permit the analytics").waitFor();
  expect(await page.getByRole("img").count()).toBe(0);
  // One market needs no selection.
  expect(await page.getByLabel("Market").count()).toBe(0);

  await page.route("**/v1/reports/**", (route) =>
    route.fulfill({ status: 503, json: { error: "The service is not available" } }),
  );
  await page.getByLabel("Time").selectOption({ label: "Last 7 days" });
  await page.getByRole("alert").getByText("The service is not available").waitFor();
});

async function usePhone() {
  await context.close();
  context = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true });
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
}

it("shows the day that a finger touched with the numbers of the present selection", async () => {
  await usePhone();
  await open(await newShop(TOTALS));
  await waitForFacts({ Searches: "1,260" });
  // The numbers of a day stay after the finger goes away.
  await page.locator("[data-day]").nth(27).tap();
  const touched = page.locator("figcaption .detail");
  const isTold = (text: string) =>
    vi.waitFor(async () => expect((await touched.innerText()).trim()).toBe(text), WAIT);
  await isTold(`${utcDay(2)}: 45 searches, 35 without results`);
  await page.getByLabel("Market").selectOption({ label: "EUR: FR" });
  await waitForFacts({ Searches: "15" });
  await isTold(`${utcDay(2)}: 0 searches, 0 without results`);

  await page.locator("[data-day]").nth(10).tap();
  await isTold(`${utcDay(19)}: 0 searches, 0 without results`);
  await page.getByLabel("Time").selectOption({ label: "Last 7 days" });
  await vi.waitFor(async () => expect(await page.locator("[data-day]").count()).toBe(7), WAIT);
  await isTold("");
});

it("forgets an old failure when the person selects something else", async () => {
  await open(await newShop(TOTALS));
  await waitForFacts({ Searches: "1,260" });
  const answers: (() => void)[] = [];
  await page.route("**/v1/reports/**", async (route) => {
    if (route.request().url().includes("only=")) {
      return route.fulfill({ status: 500, json: { error: "The server has a fault." } });
    }
    await new Promise<void>((resolve) => answers.push(resolve));
    await route.continue();
  });
  const texts = page.getByRole("combobox", { name: "Texts" });
  await texts.selectOption({ label: "Without results" });
  await page.getByRole("alert").filter({ hasText: "The server has a fault" }).waitFor();
  expect(await page.locator("dl.tiles").count()).toBe(0);
  await texts.selectOption({ label: "All" });
  await page.getByText("Reading the numbers…").waitFor();
  expect(await page.getByRole("alert").count()).toBe(0);
  await expect.poll(() => answers.length, WAIT).toBe(1);
  answers[0]?.();
  await waitForFacts({ Searches: "1,260" });
});

it("shows the searches of each month and the products, of all shoppers", async () => {
  const shop = await newShop(TOTALS);
  const store = `(select store_id from shopify_shop where domain = '${shop.domain}')`;
  await database.run(
    `insert into store_usage values
       (${store}, '2026-11-01', 1204, 310, 56),
       (${store}, '2026-12-01', 98, 1, 0)`,
  );
  await vi.waitFor(async () => {
    const products = await database.run(`select count(*) from product where store_id = ${store}`);
    expect(products.trim()).toBe("1");
  }, WAIT);
  await open(shop);
  await page.getByRole("heading", { name: "Use of your store" }).waitFor();
  await vi.waitFor(
    async () =>
      expect(await rows("Use of each month")).toEqual([
        ["December 2026", "98", "1", "0"],
        ["November 2026", "1,204", "310", "56"],
      ]),
    WAIT,
  );
  await page.getByText("Your store has 1 product in Primrow.").waitFor();
});

it("tells when no search was counted, and when it cannot read the count", async () => {
  await open(await newShop(TOTALS));
  await page.getByText("Primrow has not counted a search yet.").waitFor();
  await page.route("**/v1/usage", (route) =>
    route.fulfill({ status: 500, json: { error: "The server has a fault." } }),
  );
  await page.reload();
  await page.getByRole("alert").filter({ hasText: "The server has a fault" }).waitFor();
  await waitForFacts({ Searches: "1,260" });
  expect(await page.getByText("Primrow has not counted a search yet.").count()).toBe(0);
});

it("is usable on a phone, and shows a long text", async () => {
  await usePhone();
  const text = `<b>${"long".repeat(45)}</b>`;
  await open(await newShop([{ daysAgo: 1, text, numbers: [1, 0, 0, 0, 0, 0, 0] }]));
  await waitForFacts({ Searches: "1" });
  await page.getByText(text).waitFor();
  await page.locator("[data-day]").nth(28).tap();
  await page.getByText(/: 1 search, 0 without results$/).waitFor();
  await page.getByLabel("Time").selectOption({ label: "Last 90 days" });
  await vi.waitFor(async () => expect(await page.locator("[data-day]").count()).toBe(90), WAIT);
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(client);
});
