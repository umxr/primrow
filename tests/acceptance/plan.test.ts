// UMA-408: a merchant learns that their store comes near the maximum of its plan. The search never stops.
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { driver as shopifyDriver } from "../../packages/shopify/src/acceptance-driver.ts";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { avoidMidnight } from "./midnight.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const TEST_MS = 60_000;
/** The server saves the count each 10 seconds. */
const SAVED = { timeout: 25_000, interval: 250 };
const LIST = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;

let database: TestDatabase;
let shopify: FalseShopify;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let shops = 0;
beforeAll(async () => {
  const [postgres, engine, ...others] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
    buildPages(),
    startBrowser(),
  ]);
  database = postgres;
  [shopify, pages, browser] = others;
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
  context = await browser.newContext();
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

/** A store with 3 products. */
async function newShop() {
  const shop = await installShop(server, shopify, `plan-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: `Shirt ${id}` })),
    collections: [{ id: 1, title: "Summer", productIds: [1, 2, 3] }],
  });
  const place = new URLSearchParams({ market: gid("Market", 1), locale: "en" });
  // A preview does not count.
  await vi.waitFor(
    async () => {
      const answer = await shop.send("GET", `preview/${LIST}?${place}`);
      expect(((await answer.json()) as { total: number }).total).toBe(3);
    },
    { timeout: 30_000, interval: 200 },
  );
  return { ...shop, id: await shopifyDriver.findStoreId(database.url, shop.domain) };
}
async function ask(shop: Shop, count: number, path = "search") {
  for (let at = 0; at < count; at++) {
    expect((await shop.search(path, { q: "shirt" })).status).toBe(200);
  }
}
interface Usage {
  products: number;
  months: { month: string; searches: number }[];
  plan?: { name: string; maxProducts: number; maxSearches: number; searches: number };
}
async function readUsage(shop: Shop) {
  const answer = await shop.send("GET", "usage");
  expect(answer.status).toBe(200);
  return (await answer.json()) as Usage;
}
const waitForSearches = (shop: Shop, searches: number) =>
  vi.waitFor(async () => expect((await readUsage(shop)).months[0]?.searches).toBe(searches), SAVED);
/** What the table of the operator tells about the plan of one store. */
async function planInTable(id: string) {
  const { code, output } = await server.listStores();
  expect(code, output).toBe(0);
  const [header = "", ...lines] = output.split("\n");
  const column = header.indexOf("PLAN");
  if (column < 0) return undefined;
  return lines.find((line) => line.includes(id))?.slice(column);
}
const setPlan = async (id: string, name: string, products: number, searches: number) =>
  expect(
    await server.changePlan("set", id, name, String(products), String(searches)),
  ).toMatchObject({ code: 0, output: expect.stringContaining(id) });
const note = () => page.getByRole("note", { name: "Your plan" });

it("tells the merchant and the operator, and the search continues", {
  timeout: 2 * TEST_MS,
}, async () => {
  await avoidMidnight(TEST_MS);
  const [shop, free] = [await newShop(), await newShop()];
  // A server without plans shows nothing about them.
  expect(await planInTable(shop.id)).toBeUndefined();
  expect(await readUsage(shop)).not.toHaveProperty("plan");

  await setPlan(shop.id, "Basic", 5, 10);
  await Promise.all([ask(shop, 7), ask(shop, 9, LIST), ask(shop, 9, "autocomplete"), ask(free, 9)]);
  await waitForSearches(shop, 7);
  const basic = { name: "Basic", maxProducts: 5, maxSearches: 10 };
  expect((await readUsage(shop)).plan).toEqual({ ...basic, searches: 7 });
  expect(await planInTable(shop.id)).toBe("Basic 70%");
  expect(await planInTable(free.id)).toBe("-");
  await openInShopify(page, server, shop.domain);
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await page.getByText("Your plan is Basic, for 5 products and 10 searches each month.").waitFor();
  await page.getByText("Only the search pages count").waitFor();
  expect(await note().count()).toBe(0);

  await ask(shop, 1);
  await waitForSearches(shop, 8);
  await page.reload();
  await note().filter({ hasText: "8 of the 10 searches" }).waitFor();
  expect(await note().textContent()).toContain("does not stop");
  expect(await planInTable(shop.id)).toBe("Basic 80%");

  // `ask` examines that each of these searches is good.
  await ask(shop, 5);
  await waitForSearches(shop, 13);
  await page.reload();
  await note().filter({ hasText: "above" }).waitFor();
  expect(await note().textContent()).toContain("13 of the 10 searches");
  expect(await note().textContent()).not.toContain("products");
  expect(await planInTable(shop.id)).toBe("Basic 130%");

  expect(await server.changePlan("remove", shop.id)).toMatchObject({ code: 0 });
  expect(await readUsage(shop)).not.toHaveProperty("plan");
  await page.reload();
  await page.getByRole("heading", { name: "Use of your store" }).waitFor();
  await page.getByText("Your store has 3 products").waitFor();
  expect(await note().count()).toBe(0);
  expect(await page.getByText("Your plan is").count()).toBe(0);
});

it("looks at the products too, and only at the searches of this month", async () => {
  const shop = await newShop();
  // The clock of the merchant can be wrong, and the server knows the month.
  await page.clock.setSystemTime(Date.now() - 31 * 24 * 60 * 60_000);
  await database.run(
    `insert into store_usage values
       ('${shop.id}', (date_trunc('month', now() at time zone 'UTC') - interval '1 month')::date, 999, 0, 0)`,
  );
  await setPlan(shop.id, "Small", 4, 10);
  expect(await planInTable(shop.id)).toBe("Small 75%");
  await openInShopify(page, server, shop.domain);
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await page.getByText("Your plan is Small").waitFor();
  expect(await note().count()).toBe(0);

  await setPlan(shop.id, "Smaller", 3, 10);
  await page.reload();
  await note().filter({ hasText: "3 of the 3 products" }).waitFor();
  // The maximum itself is in the plan.
  expect(await note().textContent()).not.toContain("above");
  expect(await planInTable(shop.id)).toBe("Smaller 100%");

  await setPlan(shop.id, "Smallest", 2, 10);
  await page.reload();
  await note().filter({ hasText: "above" }).waitFor();
  expect(await note().textContent()).toContain("3 of the 2 products");
  expect(await planInTable(shop.id)).toBe("Smallest 150%");

  // The merchant must know both, or they ask for a plan that is too small.
  await database.run(
    `insert into store_usage values
       ('${shop.id}', date_trunc('month', now() at time zone 'UTC')::date, 9, 0, 0)`,
  );
  await page.reload();
  await note().filter({ hasText: "3 of the 2 products and 9 of the 10 searches" }).waitFor();
});

it("refuses a wrong command, and changes nothing", async () => {
  const shop = await newShop();
  await setPlan(shop.id, "Basic", 5, 10);
  const wrong = [
    [],
    ["set", shop.id],
    ["set", shop.id, "Pro", "5"],
    ["set", shop.id, "Pro", "5", "10", "more"],
    ["set", shop.id, "Pro", "0", "10"],
    ["set", shop.id, "Pro", "5", "-1"],
    ["set", shop.id, "Pro", "5.5", "10"],
    ["set", shop.id, "Pro", "5,000", "10"],
    ["set", shop.id, "Pro", "99999999999999999999", "10"],
    ["set", shop.id, " ", "5", "10"],
    ["set", shop.id, "Pro\nPro", "5", "10"],
    ["set", shop.id, "P".repeat(41), "5", "10"],
    ["remove", shop.id, "Basic"],
    ["remove"],
    ["change", shop.id],
    ["change", shop.id, "Pro", "5", "10"],
    ["set", shop.id, "Pro", "2147483648", "10"],
  ];
  const answers = await Promise.all(wrong.map((options) => server.changePlan(...options)));
  expect(answers.map(({ code }) => code)).toEqual(wrong.map(() => 2));
  // The command refuses these itself, and not the database.
  expect(answers.map(({ errors }) => errors).join("\n")).not.toContain("database");
  for (const id of ["none", "00000000-0000-4000-8000-000000000000"]) {
    expect((await server.changePlan("set", id, "Pro", "5", "10")).code).toBe(1);
    expect((await server.changePlan("remove", id)).code).toBe(1);
  }
  const basic = { name: "Basic", maxProducts: 5, maxSearches: 10, searches: 0 };
  expect((await readUsage(shop)).plan).toEqual(basic);
});
