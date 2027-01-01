// The shoppers of a store without a plan get no products from Primrow, and its merchant can prepare all.
// Only a correct answer of Shopify stops a search. All plans are invented.
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { driver } from "../../packages/shopify/src/acceptance-driver.ts";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import {
  type FalsePartners,
  type FalseSubscription,
  startFalsePartners,
} from "./partner-server.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, listMembers } from "./shopify-store.ts";
import { startTheme, type Theme } from "./theme.ts";

const PAID = { id: "app-id", secret: "app-secret" };
const CUSTOM = { id: "custom-app", secret: "custom-secret" };
const [OWNER, EDITOR, VIEWER] = ["1", "2", "3"];
const DAY = 24;
/** A little more than the 5 minutes after which Primrow asks again. */
const SOME_MINUTES = 0.1;
/** The server keeps the state of a store for 5 seconds. */
const SOON = { timeout: 15_000, interval: 200 };
const WAIT = { timeout: 40_000, interval: 200 };
const COLLECTION = gid("Collection", 1);
const PRODUCTS = `collections/${encodeURIComponent(COLLECTION)}/products`;
const ORDER = `collection-orders/${encodeURIComponent(COLLECTION)}`;

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const PLAN: FalseSubscription = {
  cancelAtEndOfCycle: false,
  trialEndsAt: null,
  currentBillingCycle: { endTime: inDays(300) },
  items: [{ handle: "large" }],
  pendingUpdate: null,
};

let database: TestDatabase;
let shopify: FalseShopify;
let partners: FalsePartners;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let makeServer: () => Promise<PrimrowServer>;
let theme: Theme;
let storefront: Awaited<ReturnType<typeof startTheme>>;
let shops = 0;

beforeAll(async () => {
  const [postgres, engine, ...others] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
    startFalsePartners(),
    buildPages(),
    startBrowser(),
  ]);
  database = postgres;
  [shopify, partners, pages, browser] = others;
  const key = randomBytes(32).toString("base64");
  makeServer = () =>
    createPrimrowServer(database.url, shopify.url, engine.url, {
      TRUSTED_PROXIES: "1",
      ADMIN_DIR: pages.folder,
      ENCRYPTION_KEY: key,
      SHOPIFY_APPS: [PAID, CUSTOM].map(({ id, secret }) => `${id}:${secret}`).join(","),
      FAKE_PARTNERS_URL: partners.url,
      SHOPIFY_PAID_APP: PAID.id,
      SHOPIFY_PARTNER_ID: partners.id,
      SHOPIFY_PARTNER_TOKEN: partners.token,
      SHOPIFY_PLANS: "large:Large:500:9000",
    });
  server = await makeServer();
  await server.start();
  theme = {
    products: [{ handle: "shopify-shirt", title: "Shirt of Shopify", price: 100 }],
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
  await Promise.all([shopify?.close(), partners?.close(), database?.stop(), pages?.remove()]);
});
beforeEach(() => {
  partners.fault = undefined;
});

const searches = ["search", "autocomplete", PRODUCTS];
const statuses = ({ search, publicKey, secretKey }: Shop) =>
  Promise.all(
    [publicKey, secretKey].flatMap((key) =>
      searches.map(async (path) => (await search(path, { q: "shirt" }, key)).status),
    ),
  );
const publicStatuses = ({ search }: Shop) =>
  Promise.all(searches.map(async (path) => (await search(path, { q: "shirt" })).status));
const all = (status: number) => Array.from({ length: 2 * searches.length }, () => status);
const waitForStatus = (shop: Shop, status: number) =>
  vi.waitFor(async () => expect(await statuses(shop)).toEqual(all(status)), SOON);

type Billing = { state: string; stopsAt?: string; isStopped?: boolean; url?: string };

/** A shop with a complete import, for which Shopify told if it has a plan. */
async function newShop(subscription?: FalseSubscription, { hasCustomApp = false } = {}) {
  const domain = `stop-${++shops}.myshopify.com`;
  const select = (next: FalseSubscription | undefined) => {
    if (next) partners.subscriptions.set(source.id, next);
    else partners.subscriptions.delete(source.id);
  };
  const store = {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: `Shirt ${id}` })),
    collections: [{ id: 1, title: "Summer", productIds: [1, 2, 3] }],
  };
  const source = shopify.addShop(domain, store);
  select(subscription);
  if (hasCustomApp) expect((await server.of(CUSTOM).openApp(domain)).status).toBe(200);
  const shop = await installShop(server, { ...shopify, addShop: () => source }, domain, store);
  await vi.waitFor(async () => {
    expect(await (await server.readImport(domain)).json()).toMatchObject({ state: "done" });
  }, WAIT);
  const billing = async (app = PAID) => {
    const answer = await server.of(app).asMerchant(domain, "/v1/billing");
    expect(answer.status).toBe(200);
    return (await answer.json()) as Billing;
  };
  await vi.waitFor(async () => expect((await billing()).state).not.toBe("unknown"), WAIT);
  return {
    ...shop,
    billing,
    id: await driver.findStoreId(database.url, domain),
    select,
    async open(user = OWNER) {
      const answer = await server.openApp(domain, user);
      expect(answer.status, server.log.slice(-2000)).toBe(200);
      return (await answer.json()) as { stop?: Billing };
    },
    /** Lets the time go by for the billing. */
    age: (hours: number) => driver.ageBilling(database.url, domain, hours),
    questions: () => partners.requests.filter(({ shopId }) => shopId === source.id).length,
  };
}
type PlanShop = Awaited<ReturnType<typeof newShop>>;
/** Waits until the background asked Shopify again after the time went by, and saved the answer. */
async function ageAndRead(shop: PlanShop, hours: number) {
  const before = shop.questions();
  const failures = () => server.log.split(`did not read the plan of store ${shop.id}`).length;
  const failuresBefore = failures();
  const readTime = async () =>
    (await driver.readBillingTime(database.url, shop.domain))?.getTime() ?? 0;
  const lastTime = await readTime();
  await shop.age(hours);
  await vi.waitFor(async () => {
    expect(shop.questions()).toBe(before + 1);
    if (partners.fault) expect(failures()).toBe(failuresBefore + 1);
    else expect(await readTime()).toBeGreaterThan(lastTime);
  }, SOON);
}
/** The server starts one read each second, so an answer can come after the end of the opening. */
const waitForBilling = (shop: PlanShop, facts: Partial<Billing>) =>
  vi.waitFor(async () => expect(await shop.billing()).toMatchObject(facts), SOON);
async function losePlan(shop: PlanShop) {
  shop.select(undefined);
  await shop.open();
  await waitForBilling(shop, { state: "none", isStopped: false });
}
/** A store that lost its plan, and has its 14 days. */
async function shopWithLostPlan() {
  const shop = await newShop(PLAN);
  await losePlan(shop);
  return shop;
}
const daysUntil = ({ stopsAt = "" }: Billing) => (Date.parse(stopsAt) - Date.now()) / 86_400_000;

async function pin({ send }: Shop, id: number) {
  const rules = [{ name: "Summer", collections: [COLLECTION], pin: [gid("Product", id)] }];
  const saved = await send("PUT", "rules/draft", { rules });
  expect(saved.status).toBe(200);
  const { version } = (await saved.json()) as { version: number };
  expect((await send("POST", "rules/publish", { version })).status).toBe(200);
}

/** What a shopper sees on a page of the theme. */
async function titlesInTheme({ publicKey }: Shop, path: string) {
  theme.connection = { url: server.url, key: publicKey };
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(storefront.url + path);
    // The products of Primrow, or the ones of Shopify.
    await page.locator("[data-state=ready], [data-state=shop]").waitFor({ timeout: 10_000 });
    const titles = await page.getByRole("listitem").getByRole("heading").allTextContents();
    expect(errors).toEqual([]);
    expect(await page.getByRole("alert").count()).toBe(0);
    return titles.map((title) => title.trim()).sort();
  } finally {
    await context.close();
  }
}

it("lets a new merchant prepare all without a plan, and the shoppers get Primrow when the store has one", async () => {
  const shop = await newShop();
  const { stop } = await shop.open();
  const billing = await shop.billing();
  expect(billing).toEqual({
    ...{ state: "none", isStopped: true, stopsAt: expect.any(String) },
    url: expect.stringContaining("/pricing_plans"),
  });
  expect(stop).toEqual(billing);
  expect(Math.abs(daysUntil(billing))).toBeLessThan(0.01);
  await waitForStatus(shop, 503);
  const paths = ["/collections/summer", "/search?q=shirt"];
  for (const path of paths) expect(await titlesInTheme(shop, path)).toEqual(["Shirt of Shopify"]);

  await pin(shop, 2);
  // The merchant sees the products in the app, and a stop is the same for each key.
  const preview = "preview/search?q=shirt&country=GB&locale=en";
  const unsaved = { rules: [], synonyms: [] };
  const inApp = await server.asMerchant(shop.domain, `/v1/${preview}`, {
    method: "POST",
    body: JSON.stringify(unsaved),
  });
  expect(await inApp.json()).toMatchObject({ total: 3 });
  expect((await shop.send("POST", preview, unsaved)).status).toBe(503);
  // This one is for the stop by the operator, so the app shows one note and not two.
  expect(await shop.get("store", {}, shop.secretKey)).toMatchObject({ isStopped: false });

  shop.select(PLAN);
  expect(await shop.open()).not.toHaveProperty("stop");
  expect(await shop.billing()).toMatchObject({ state: "active", plan: "Large" });
  await waitForStatus(shop, 200);
  const own = ["Shirt 1", "Shirt 2", "Shirt 3"];
  for (const path of paths) expect(await titlesInTheme(shop, path)).toEqual(own);
});

// Each of these tests has its own stores, and none changes the answers for all stores.
describe.concurrent("a new store without a plan", () => {
  it("gets the plan that Shopify tells some minutes after the return", async () => {
    const shop = await newShop();
    await shop.open();
    shop.select(PLAN);
    await waitForStatus(shop, 503);
    await ageAndRead(shop, SOME_MINUTES);
    await waitForStatus(shop, 200);
  });

  it("is a question to Shopify one time after 5 minutes, and then each 6 hours", async () => {
    const shop = await newShop();
    await ageAndRead(shop, SOME_MINUTES);
    const questions = shop.questions();
    await shop.age(5.5);
    await sleep(3000);
    expect(shop.questions()).toBe(questions);
    await ageAndRead(shop, 0.5);
  });

  it("is no problem for the operator, who sees it in the table", async () => {
    const [without, lost] = [await newShop(), await shopWithLostPlan()];
    const { stopsAt = "" } = await lost.billing();
    const { output } = await server.listStores();
    const lineOf = ({ id }: PlanShop) => output.split("\n").find((line) => line.includes(id));
    expect(lineOf(without)).toMatch(/^good .* none \(stopped\)$/);
    expect(lineOf(lost)).toMatch(new RegExp(`^good .* none \\(stops ${stopsAt.slice(0, 10)}\\)$`));
    expect(output).not.toContain(`${without.id}: `);
    const { output: alert } = await server.listStores(["--alert"], "{}");
    expect(alert.split("\n").slice(1).join("\n")).not.toContain(without.id);
  });

  it("gives the same answer to a shopper as a stop by the operator", async () => {
    const [without, stopped] = [await newShop(), await newShop(PLAN)];
    expect((await server.switchStore("stop", stopped.id)).code).toBe(0);
    await Promise.all([without, stopped].map((shop) => waitForStatus(shop, 503)));
    const answers = await Promise.all(
      [without, stopped].map(async ({ search }) => {
        const answer = await search("search", { q: "shirt" });
        return [await answer.text(), answer.headers.get("retry-after")];
      }),
    );
    expect(answers[0]).toEqual(answers[1]);
    expect(String(answers[0])).not.toMatch(/plan|pay|bill|merchant/i);
  });
});

describe.concurrent("a store that lost its plan", () => {
  it("stops at the exact end, and not at the next regular read", async () => {
    const shop = await shopWithLostPlan();
    await ageAndRead(shop, 14 * DAY - 2);
    expect(await shop.billing()).toMatchObject({ isStopped: false });
    await ageAndRead(shop, 2);
    await vi.waitFor(
      async () => expect(await shop.billing()).toMatchObject({ isStopped: true }),
      SOON,
    );
  });

  it("gives a store with a custom app 14 days, and its search continues without the paid app", async () => {
    const shop = await newShop(undefined, { hasCustomApp: true });
    const billing = await shop.billing();
    expect(billing).toMatchObject({ state: "none", isStopped: false });
    expect(daysUntil(billing)).toBeCloseTo(14, 1);
    await waitForStatus(shop, 200);
    await ageAndRead(shop, 14 * DAY);
    await waitForStatus(shop, 503);
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    await waitForStatus(shop, 200);
    expect(await shop.billing(CUSTOM)).toEqual({ state: "off" });
  });

  it("gives no new time after an uninstall and a new installation", async () => {
    const shop = await shopWithLostPlan();
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    await shop.open();
    await waitForBilling(shop, { state: "none", isStopped: true });
    await waitForStatus(shop, 503);
  });

  it("stays stopped after an uninstall, and until Shopify tells a plan for a new installation", async () => {
    const shop = await newShop();
    await waitForStatus(shop, 503);
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    await sleep(6000);
    expect(await publicStatuses(shop)).toEqual(searches.map(() => 503));
    await shop.open();
    await waitForBilling(shop, { state: "none", isStopped: true });
    expect(await statuses(shop)).toEqual(all(503));
    shop.select(PLAN);
    await shop.open();
    await waitForStatus(shop, 200);
  });

  it("keeps the stop by the operator and the one without a plan separate", async () => {
    const shop = await newShop();
    await waitForStatus(shop, 503);
    expect((await server.switchStore("stop", shop.id)).code).toBe(0);
    const started = await server.switchStore("start", shop.id);
    expect(started).toMatchObject({ code: 0, output: expect.stringContaining("no plan") });
    await sleep(6000);
    expect(await statuses(shop)).toEqual(all(503));

    expect((await server.switchStore("stop", shop.id)).code).toBe(0);
    shop.select(PLAN);
    await shop.open();
    await waitForBilling(shop, { state: "active" });
    await sleep(6000);
    expect(await statuses(shop)).toEqual(all(503));
    const last = await server.switchStore("start", shop.id);
    expect(last.output).not.toContain("no plan");
    await waitForStatus(shop, 200);
  });

  it("gets 14 new days when it had a new plan in between", async () => {
    const shop = await shopWithLostPlan();
    await ageAndRead(shop, 10 * DAY);
    shop.select(PLAN);
    await shop.open();
    await waitForBilling(shop, { state: "active" });
    await losePlan(shop);
    expect(daysUntil(await shop.billing())).toBeCloseTo(14, 1);
  });

  it("gets no order of Primrow in its theme after the stop, and can end the old one", async () => {
    const shop = await newShop(PLAN);
    const first = () => {
      const [summer] = shop.source.store.collections;
      return summer && listMembers(shop.source.store, summer)[0]?.id;
    };
    shop.source.canWrite = true;
    await pin(shop, 2);
    expect((await shop.send("PUT", ORDER)).status).toBe(204);
    await vi.waitFor(() => expect(first()).toBe(2), WAIT);

    await losePlan(shop);
    await ageAndRead(shop, 14 * DAY);
    await waitForStatus(shop, 503);
    await pin(shop, 3);
    await database.run(
      `update shopify_collection_order set due_at = now() where shop = '${shop.domain}'`,
    );
    await sleep(3000);
    expect(first()).toBe(2);
    expect((await shop.send("DELETE", ORDER)).status).toBe(204);
    await vi.waitFor(() => expect(first()).toBe(1), WAIT);
  });
});

it("keeps the search of a store that lost its plan for 14 days, and stops only after a new correct answer", async () => {
  const shop = await shopWithLostPlan();
  const first = await shop.billing();
  expect(daysUntil(first)).toBeCloseTo(14, 1);
  // More answers do not move the end.
  await ageAndRead(shop, 13 * DAY);
  expect(daysUntil(await shop.billing())).toBeCloseTo(1, 1);

  partners.fault = (response) => response.destroy();
  await ageAndRead(shop, 1.1 * DAY);
  await sleep(6000); // Longer than the server keeps the state of a store.
  expect(await statuses(shop)).toEqual(all(200));
  expect(await shop.billing()).toMatchObject({ state: "none", isStopped: false });

  partners.fault = undefined;
  await ageAndRead(shop, SOME_MINUTES);
  await waitForStatus(shop, 503);
  const stopped = await shop.billing();
  expect(stopped).toMatchObject({ state: "none", isStopped: true });
  expect(Math.abs(daysUntil(stopped))).toBeLessThan(0.01);

  // An error does not start it either.
  partners.fault = (response) => response.writeHead(503).end();
  await ageAndRead(shop, 7);
  await shop.open();
  await sleep(6000);
  expect(await statuses(shop)).toEqual(all(503));

  partners.fault = undefined;
  shop.select(PLAN);
  await shop.open();
  await waitForStatus(shop, 200);
});

describe("the start of a server", () => {
  it("ends the stop without the settings or with a different paid app", async () => {
    const shop = await newShop();
    await waitForStatus(shop, 503);
    const off = Object.fromEntries(
      ["PAID_APP", "PARTNER_ID", "PARTNER_TOKEN", "PLANS"].map((name) => [`SHOPIFY_${name}`, ""]),
    );
    for (const settings of [off, { SHOPIFY_PAID_APP: CUSTOM.id }]) {
      await server.crash();
      await server.start(settings);
      await waitForStatus(shop, 200);
      expect(await shop.billing()).toEqual({ state: "off" });
      // The store still has no plan, so the next correct answer stops it again.
      await server.crash();
      await server.start();
      await waitForStatus(shop, 503);
    }
  });

  it("learns the plan that an older database does not know, also with two servers", async () => {
    const shop = await newShop();
    await waitForStatus(shop, 503);
    await server.crash();
    shop.select(PLAN);
    await shop.age(DAY);
    const second = await makeServer();
    try {
      await Promise.all([server.start(), second.start()]);
      await waitForStatus(shop, 200);
      // Both servers answer, and only one of them read the plan.
      const query = new URLSearchParams({
        ...{ key: shop.publicKey, market: gid("Market", 1), locale: "en" },
      });
      const searchThere = async () => (await fetch(`${second.url}/v1/search?${query}`)).status;
      await vi.waitFor(async () => expect(await searchThere()).toBe(200), SOON);
      await losePlan(shop);
      await ageAndRead(shop, 14 * DAY);
      await vi.waitFor(async () => expect(await searchThere()).toBe(503), SOON);
      await waitForStatus(shop, 503);
    } finally {
      await second.crash();
    }
  });
});

describe("the page", () => {
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    errors = [];
  });
  afterEach(async () => {
    await context.close();
    expect(errors).toEqual([]);
  });

  async function openAs({ domain }: PlanShop, user = OWNER) {
    page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await openInShopify(page, server, domain, user);
  }
  const note = () => page.getByRole("note", { name: "Your plan" });
  const link = () => note().getByRole("link", { name: "Select a plan" });
  const step = () =>
    page.getByRole("listitem").filter({ hasText: "Show Primrow to your shoppers" });
  const INVITATION = "Your shoppers get Primrow as soon as your store has a plan.";
  async function addPerson({ domain, source, open }: PlanShop, user: string, role: string) {
    source.staff[user] = {
      ...{ first_name: role, last_name: "Example", email: `${role}@${domain}.example.com` },
      ...{ email_verified: true, account_owner: false },
    };
    await open(user);
    const answer = await server.asMerchant(domain, "/v1/people");
    const { people } = (await answer.json()) as { people: { id: string; name: string }[] };
    const path = `/v1/people/${people.find(({ name }) => name.startsWith(role))?.id}`;
    const init = { method: "PUT", body: JSON.stringify({ role }) };
    expect((await server.asMerchant(domain, path, init)).status).toBe(200);
  }

  it("invites a new merchant to select a plan, and does not look for a fault in the theme", async () => {
    const shop = await newShop();
    await addPerson(shop, EDITOR, "editor");
    await addPerson(shop, VIEWER, "viewer");
    await openAs(shop);
    await note().filter({ hasText: INVITATION }).waitFor();
    await link().waitFor();
    expect(await page.getByRole("alert").count()).toBe(0);
    await step().getByText(INVITATION).waitFor();
    // Only the full window can show the page of Shopify, and not the frame of the app.
    const inStep = step().getByRole("link", { name: "Select a plan" });
    const { url } = await shop.billing();
    expect([await inStep.getAttribute("href"), await inStep.getAttribute("target")]).toEqual([
      ...[url, "_top"],
    ]);
    expect(await step().textContent()).not.toMatch(/password|search page/);
    await page.getByText("Primrow in your Shopify theme").first().click();
    await page.getByText("Your store has no plan now").waitFor();
    // The app does not know this.
    expect(await page.getByText("Your theme is correct").count()).toBe(0);

    for (const [user, links] of [
      [EDITOR, 1],
      [VIEWER, 0],
    ] as const) {
      await openAs(shop, user);
      await note().filter({ hasText: INVITATION }).waitFor();
      await step().getByText(INVITATION).waitFor();
      if (links) await link().waitFor();
      else await page.getByText("You can only read here.").first().waitFor();
      expect(await link().count()).toBe(links);
      expect(await step().getByRole("link").count()).toBe(links);
    }

    shop.select(PLAN);
    await openAs(shop);
    await page.getByRole("listitem").filter({ hasText: "password" }).waitFor();
    expect(await page.getByText(INVITATION).count()).toBe(0);
  });

  it.each(["a store without a plan", "a stop by the operator"])(
    "does not tell after a publication that shoppers get it in some seconds, for %s",
    async (stop) => {
      const isByOperator = stop.includes("operator");
      const shop = await newShop(isByOperator ? PLAN : undefined);
      if (isByOperator) expect((await server.switchStore("stop", shop.id)).code).toBe(0);
      for (const id of [1, 2]) await pin(shop, id);
      await openAs(shop);
      const view = (name: string) => page.getByRole("button", { name, exact: true }).click();
      const later = "when Primrow is on for your store.";
      await view("Filters");
      await page.getByText(`Published. Shoppers see a change ${later}`, { exact: true }).waitFor();
      await view("History");
      await page.getByRole("button", { name: /^Bring version/ }).click();
      await page.getByText(new RegExp(`^Shoppers then get version \\d+ ${later}$`)).waitFor();
      expect(await page.getByText("Shoppers have this version").count()).toBe(0);

      if (isByOperator) expect((await server.switchStore("start", shop.id)).code).toBe(0);
      shop.select(PLAN);
      await shop.open();
      await waitForBilling(shop, { state: "active" });
      await page.reload();
      await page.getByText("Shoppers have this version").waitFor();
      await view("Filters");
      await page.getByText("Published. Shoppers see a change after 10 seconds").waitFor();
    },
  );

  it("promises nothing with a plan while the operator also stopped the store", async () => {
    const shop = await newShop();
    expect((await server.switchStore("stop", shop.id)).code).toBe(0);
    await openAs(shop);
    await page.getByRole("alert").filter({ hasText: "Primrow is stopped" }).waitFor();
    await page.getByRole("button", { name: "Reports", exact: true }).click();
    const inReports = page.getByRole("group", { name: "Your plan" });
    for (const place of [note(), step(), inReports]) {
      await place.getByText("Your store has no plan.").waitFor();
      await place.getByRole("link", { name: "Select a plan" }).waitFor();
    }
    expect(await page.getByText("as soon as your store has a plan").count()).toBe(0);
  });

  it("tells about the stop while Shopify does not tell the plan of a new installation", async () => {
    const shop = await newShop();
    await pin(shop, 1);
    const { url } = await shop.billing();
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    shop.select(PLAN);
    partners.fault = (response) => response.destroy();
    await openAs(shop);
    const WAITS = "waits for the answer of Shopify about your plan";
    await note().getByText(WAITS).waitFor();
    expect(await shop.billing()).toEqual({ state: "unknown", isStopped: true, url });
    expect(await publicStatuses(shop)).toEqual(searches.map(() => 503));
    const link = (place: Locator) => place.getByRole("link", { name: "See the plans" });
    await link(note()).waitFor();

    await step().getByText(WAITS).waitFor();
    expect(await link(step()).getAttribute("href")).toBe(url);
    expect(await step().textContent()).not.toMatch(/password|search page/);
    await page.getByText("Primrow in your Shopify theme").first().click();
    await page.getByText("so the blocks show the products of Shopify").waitFor();

    const view = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const later = "when Primrow is on for your store.";
    await view("Filters");
    await page.getByText(`Published. Shoppers see a change ${later}`, { exact: true }).waitFor();
    await view("History");
    await page.getByRole("heading", { name: "Version 1" }).waitFor();
    expect(await page.getByText("Shoppers have this version").count()).toBe(0);
    await view("Reports");
    await page.getByRole("group", { name: "Your plan" }).getByText(WAITS).waitFor();
    // Nobody knows this yet.
    expect(await page.getByText("Your store has no plan").count()).toBe(0);
    expect(await page.getByText(INVITATION).count()).toBe(0);

    // With both stops, a plan does not start the search.
    expect((await server.switchStore("stop", shop.id)).code).toBe(0);
    await page.reload();
    for (const place of [note(), step()])
      await place.getByText("Shopify did not tell your plan yet.").waitFor();
    expect(await page.getByText(WAITS).count()).toBe(0);
    expect((await server.switchStore("start", shop.id)).code).toBe(0);

    partners.fault = undefined;
    await ageAndRead(shop, SOME_MINUTES);
    await waitForStatus(shop, 200);
    await page.reload();
    await view("History");
    await page.getByText("Shoppers have this version").waitFor();
    expect(await note().count()).toBe(0);
  });

  it("tells about no stop in the first steps when Shopify tells the plan after the opening", async () => {
    const shop = await newShop();
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    shop.select(PLAN);
    // An opening waits 4 seconds for the plan, and the server 5. So the answer comes between them.
    const { promise: opened, resolve: endOpening } = Promise.withResolvers<void>();
    partners.fault = async (response) => {
      await opened;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: { activeSubscription: PLAN } }));
    };
    const session = context
      .waitForEvent("response", (answer) => answer.url().endsWith("/shopify/session"))
      .finally(endOpening);
    await openAs(shop);
    expect(await (await session).json()).toMatchObject({ stop: { state: "unknown" } });
    await step().getByText("password").waitFor();
    expect(await shop.billing()).toMatchObject({ state: "active" });
    await page.getByText("Primrow in your Shopify theme").first().click();
    await page.getByText("These links open the theme editor").waitFor();
    expect(await page.getByText("so the blocks show the products of Shopify").count()).toBe(0);
    expect(await note().count()).toBe(0);
  });

  it("tells the exact end of the 14 days, and then that Primrow is stopped", async () => {
    const shop = await shopWithLostPlan();
    const { stopsAt = "" } = await shop.billing();
    await openAs(shop);
    const time = await page.evaluate(
      (at) => new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }),
      stopsAt,
    );
    await note().filter({ hasText: "Your store has no plan." }).waitFor();
    expect(await note().textContent()).toContain(time);
    await link().waitFor();
    expect(await page.getByText(INVITATION).count()).toBe(0);

    // Shopify is silent at the end, so the search continues.
    partners.fault = (response) => response.destroy();
    await ageAndRead(shop, 14 * DAY + 1);
    await page.reload();
    await note().filter({ hasText: "Your store has no plan." }).waitFor();
    expect(await note().textContent()).toContain("soon");

    partners.fault = undefined;
    await ageAndRead(shop, SOME_MINUTES);
    await page.reload();
    await note().filter({ hasText: INVITATION }).waitFor();
  });

  it("tells before the end of a cancelled plan that the search continues for 14 days", async () => {
    const shop = await newShop({ ...PLAN, cancelAtEndOfCycle: true });
    await openAs(shop);
    await note().filter({ hasText: "Your plan Large is cancelled." }).waitFor();
    expect(await note().textContent()).toContain("14 days");
  });
});
