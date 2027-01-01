// A merchant pays for a plan in Shopify, and Primrow shows it. Nothing stops. All plans are invented.
import { randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { driver } from "../../packages/shopify/src/acceptance-driver.ts";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { type MailServer, startMailServer } from "./mail-server.ts";
import {
  appGid,
  type FalsePartners,
  type FalseSubscription,
  startFalsePartners,
} from "./partner-server.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

/** What the tests need from the connector, because they do not know its tables. */
export interface BillingDriver {
  /** Makes the last answer of Shopify about the plan older. */
  ageBilling(databaseUrl: string, shop: string, hours: number): Promise<void>;
}

const PAID = { id: "app-id", secret: "app-secret" };
const CUSTOM = { id: "custom-app", secret: "custom-secret" };
const PLANS = "tiny:Tiny:3:10,large:Large:500:9000";
const TINY = { name: "Tiny", maxProducts: 3, maxSearches: 10 };
const LARGE = { name: "Large", maxProducts: 500, maxSearches: 9000 };
const [OWNER, VIEWER] = ["1", "2"];
const WAIT = { timeout: 15_000, interval: 100 };
const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [{ id: 1, title: "Linen shirt" }],
  collections: [],
};

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const active = (handle: string | null, endTime = inDays(20)): FalseSubscription => ({
  cancelAtEndOfCycle: false,
  trialEndsAt: null,
  currentBillingCycle: { endTime },
  items: [{ handle }],
  pendingUpdate: null,
});
const trial = (handle: string, trialEndsAt = inDays(14)): FalseSubscription => ({
  ...active(handle),
  trialEndsAt,
  currentBillingCycle: null,
});
const cancelled = (subscription: FalseSubscription) => ({
  ...subscription,
  cancelAtEndOfCycle: true,
});

let database: TestDatabase;
let shopify: FalseShopify;
let partners: FalsePartners;
let mail: MailServer;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let shops = 0;

const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const billingSettings = () => ({
  SHOPIFY_PAID_APP: PAID.id,
  SHOPIFY_PARTNER_ID: partners.id,
  SHOPIFY_PARTNER_TOKEN: partners.token,
  SHOPIFY_PLANS: PLANS,
});
const makeServer = (settings: Record<string, string> = billingSettings()) =>
  createPrimrowServer(database.url, shopify.url, undefined, (url) => ({
    PUBLIC_URL: url,
    SMTP_URL: mail.url,
    EMAIL_FROM: "Primrow <primrow@example.com>",
    TRUSTED_PROXIES: "1",
    ADMIN_DIR: pages.folder,
    ENCRYPTION_KEY,
    SHOPIFY_APPS: [PAID, CUSTOM].map(({ id, secret }) => `${id}:${secret}`).join(","),
    FAKE_PARTNERS_URL: partners.url,
    ...settings,
  }));

beforeAll(async () => {
  [database, shopify, partners, mail, pages, browser] = await Promise.all([
    startPostgres(),
    startFalseShopify(),
    startFalsePartners(),
    startMailServer(),
    buildPages(),
    startBrowser(),
  ]);
  server = await makeServer();
  await server.start();
}, 300_000);
afterAll(async () => {
  await Promise.all([browser?.close(), server?.crash()]);
  await Promise.all([shopify?.close(), partners?.close(), mail?.close()]);
  await Promise.all([database?.stop(), pages?.remove()]);
});
beforeEach(() => {
  partners.fault = undefined;
});
afterEach(() => {
  expect(server.log).not.toContain(partners.token);
  expect(shopify.mistakes).toEqual([]);
});

interface Usage {
  products: number;
  plan?: { name: string; maxProducts: number; maxSearches: number; searches: number };
}

/** A shop on Shopify. Nobody opened an app there yet. */
function newShop() {
  const name = `billing-${++shops}`;
  const domain = `${name}.myshopify.com`;
  const source = shopify.addShop(domain, STORE);
  const url = `https://admin.shopify.com/store/${name}/charges/${PAID.id}/pricing_plans`;
  const open = async (app = PAID, user = OWNER) => {
    const { status } = await server.of(app).openApp(domain, user);
    expect(status, server.log.slice(-2000)).toBe(200);
  };
  const read = async <T>(path: string, app = PAID, user = OWNER) => {
    const answer = await server.of(app).asMerchant(domain, path, {}, user);
    const text = await answer.text();
    expect(text).not.toContain(partners.token);
    expect(answer.status, text).toBe(200);
    return JSON.parse(text) as T;
  };
  return {
    domain,
    source,
    url,
    open,
    /** The merchant selects or changes the plan on the page of Shopify. */
    select(subscription: FalseSubscription | undefined) {
      if (subscription) partners.subscriptions.set(source.id, subscription);
      else partners.subscriptions.delete(source.id);
    },
    billing: (app = PAID, user = OWNER) => read<object>("/v1/billing", app, user),
    /** The maximums that the store has now. */
    async maximums(app = PAID) {
      const { plan } = await read<Usage>("/v1/usage", app);
      if (!plan) return undefined;
      const { searches, ...maximums } = plan;
      return maximums;
    },
    questions: () => partners.requests.filter(({ shopId }) => shopId === source.id),
    id: () => driver.findStoreId(database.url, domain),
    /** Makes this person a viewer. */
    async addViewer() {
      source.staff[VIEWER] = {
        ...{ first_name: "Vic", last_name: "Viewer", email: `vic@${name}.example.com` },
        ...{ email_verified: true, account_owner: false },
      };
      await open(PAID, VIEWER);
      const { people } = await read<{ people: { id: string; isYou: boolean }[] }>("/v1/people");
      const path = `/v1/people/${people.find(({ isYou }) => !isYou)?.id}`;
      const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
      expect((await server.asMerchant(domain, path, init)).status).toBe(200);
    },
  };
}
type BillingShop = ReturnType<typeof newShop>;
/** A shop that already has this plan. */
async function shopWith(subscription: FalseSubscription) {
  const shop = newShop();
  shop.select(subscription);
  await shop.open();
  return shop;
}

describe("the plan of a merchant", () => {
  it("goes from no plan to a trial, a paid plan, a smaller plan and the end", async () => {
    const shop = newShop();
    const { url } = shop;
    await shop.open();
    expect(await shop.billing()).toEqual({ state: "none", url });
    expect(await shop.maximums()).toBeUndefined();
    expect(shop.questions()[0]).toMatchObject({ appId: appGid(PAID.id), shopId: shop.source.id });

    // The merchant selects a plan, and Shopify opens the app again.
    const endsAt = inDays(14);
    shop.select(trial("large", endsAt));
    await shop.open();
    expect(await shop.billing()).toEqual({ state: "trial", plan: "Large", endsAt, url });
    expect(await shop.maximums()).toEqual(LARGE);

    const renewsAt = inDays(30);
    shop.select(active("large", renewsAt));
    await shop.open();
    expect(await shop.billing()).toEqual({ state: "active", plan: "Large", renewsAt, url });

    // A downgrade waits until the end of the cycle, so the maximums stay until then.
    shop.select({
      ...active("large", renewsAt),
      pendingUpdate: { items: [{ handle: "tiny" }] },
    });
    await shop.open();
    const waiting = { state: "active", plan: "Large", renewsAt, next: { plan: "Tiny" }, url };
    expect(await shop.billing()).toEqual(waiting);
    expect(await shop.maximums()).toEqual(LARGE);
    shop.select(active("tiny", renewsAt));
    await shop.open();
    expect(await shop.billing()).toEqual({ state: "active", plan: "Tiny", renewsAt, url });
    expect(await shop.maximums()).toEqual(TINY);

    shop.select(cancelled(active("tiny", renewsAt)));
    await shop.open();
    const ending = { state: "ending", plan: "Tiny", endsAt: renewsAt, url };
    expect(await shop.billing()).toEqual(ending);
    expect(await shop.maximums()).toEqual(TINY);
    shop.select(undefined);
    await shop.open();
    expect(await shop.billing()).toEqual({ state: "none", url });
    expect(await shop.maximums()).toBeUndefined();
  });

  it("tells the end of a trial that the merchant cancelled", async () => {
    const endsAt = inDays(5);
    const shop = await shopWith(cancelled(trial("tiny", endsAt)));
    expect(await shop.billing()).toEqual({ state: "ending", plan: "Tiny", endsAt, url: shop.url });
  });

  it("stays cancelled after an uninstall and a new installation", async () => {
    const endsAt = inDays(9);
    const shop = await shopWith(active("large", endsAt));
    expect(await shop.billing()).toMatchObject({ state: "active" });
    shop.select(cancelled(active("large", endsAt)));
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    await shop.open();
    expect(await shop.billing()).toMatchObject({ state: "ending", plan: "Large", endsAt });
    expect(await shop.maximums()).toEqual(LARGE);

    // The cycle ends while the app is not there.
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    shop.select(undefined);
    await shop.open();
    expect(await shop.billing()).toEqual({ state: "none", url: shop.url });
    shop.select(active("tiny"));
    await shop.open();
    expect(await shop.billing()).toMatchObject({ state: "active", plan: "Tiny" });
  });

  it("has no maximums when the server does not know it", async () => {
    const shop = await shopWith(active("tiny"));
    for (const handle of ["golden-plan", null]) {
      shop.select(active(handle));
      const before = server.log.length;
      const questions = shop.questions().length;
      await shop.open();
      expect(await shop.billing()).toEqual({
        ...{ state: "active", renewsAt: expect.any(String) },
        url: shop.url,
      });
      expect(await shop.maximums()).toBeUndefined();
      const lines = server.log
        .slice(before)
        .split("\n")
        .filter((line) => line.includes("SHOPIFY_PLANS"));
      expect(lines.length).toBe(shop.questions().length - questions);
      expect(lines[0]).toContain(await shop.id());
      if (handle) expect(lines[0]).toContain(handle);
    }
    shop.select({ ...active("tiny"), pendingUpdate: { items: [{ handle: "golden-plan" }] } });
    await shop.open();
    expect(await shop.billing()).toMatchObject({ plan: "Tiny", next: {} });
  });
});

describe("without a correct answer of Shopify", () => {
  const json = (status: number, body: string) => (response: ServerResponse) =>
    response.writeHead(status, { "content-type": "application/json" }).end(body);
  const data = (activeSubscription: unknown) =>
    json(200, JSON.stringify({ data: activeSubscription }));
  const faults: [string, (response: ServerResponse) => unknown][] = [
    ["no answer", (response) => response.destroy()],
    ["401", json(401, '{"errors":"Invalid API key or access token"}')],
    ["429", json(429, "{}")],
    ["503", json(503, "<html>")],
    ["a wrong JSON", json(200, '{"data":')],
    ["null", json(200, "null")],
    ["no data", json(200, "{}")],
    ["no field", data({})],
    ["an empty plan", data({ activeSubscription: {} })],
    ["a plan without items", data({ activeSubscription: { ...active("tiny"), items: null } })],
    ["a wrong time", data({ activeSubscription: active("tiny", "soon") })],
    ["a wrong end", data({ activeSubscription: { ...active("tiny"), cancelAtEndOfCycle: "no" } })],
    [
      "an error with null",
      json(200, '{"data":{"activeSubscription":null},"errors":[{"message":"Internal"}]}'),
    ],
  ];

  it("keeps the plan that it knows, and the app operates", async () => {
    const shop = await shopWith(active("large"));
    const known = await shop.billing();
    expect(known).toMatchObject({ state: "active", plan: "Large" });
    for (const [name, fault] of faults) {
      partners.fault = fault;
      const before = server.log.length;
      const questions = shop.questions().length;
      await shop.open();
      expect(await shop.billing(), name).toEqual(known);
      expect(await shop.maximums(), name).toEqual(LARGE);
      expect(shop.questions().length, name).toBeGreaterThan(questions);
      expect(server.log.slice(before), name).toContain(await shop.id());
    }
  });

  it("does not say that a new store has no plan, and learns it at the next opening", async () => {
    const shop = newShop();
    shop.select(active("tiny"));
    for (const [name, fault] of faults) {
      partners.fault = fault;
      await shop.open();
      expect(await shop.billing(), name).toEqual({ state: "unknown", url: shop.url });
    }
    partners.fault = undefined;
    await shop.open();
    expect(await shop.billing()).toMatchObject({ state: "active", plan: "Tiny" });
  });

  it("opens the app after some seconds when Shopify is silent", async () => {
    const shop = newShop();
    partners.fault = () => {};
    const start = performance.now();
    await shop.open();
    expect(performance.now() - start).toBeLessThan(6000);
    // The page of a known plan does not wait.
    partners.fault = undefined;
    shop.select(active("tiny"));
    await shop.open();
    await shop.billing();
    partners.fault = () => {};
    const next = performance.now();
    await shop.open();
    expect(performance.now() - next).toBeLessThan(2000);
  });

  it("sends the token to no different server", async () => {
    let requests = 0;
    const thief = createServer((_, response) => {
      requests++;
      response.end("{}");
    });
    await new Promise<void>((resolve) => thief.listen(0, "127.0.0.1", resolve));
    const location = `http://127.0.0.1:${(thief.address() as AddressInfo).port}/`;
    partners.fault = (response) => response.writeHead(307, { location }).end();
    const shop = newShop();
    await shop.open();
    expect(await shop.billing()).toMatchObject({ state: "unknown" });
    expect(shop.questions().length).toBeGreaterThan(0);
    expect(requests).toBe(0);
    thief.close();
  });
});

describe("in the background", () => {
  it("reads the plan again after 6 hours, slowly, and one time with two servers", async () => {
    const all: BillingShop[] = [];
    for (let count = 0; count < 6; count++) all.push(await shopWith(active("tiny")));
    const second = await makeServer();
    await second.start();
    try {
      await Promise.all(all.map(({ domain }) => driver.ageBilling(database.url, domain, 5)));
      for (const shop of all) shop.select(active("large"));
      const start = partners.requests.length;
      await sleep(3000);
      expect(partners.requests.length, "after 5 hours").toBe(start);

      await Promise.all(all.map(({ domain }) => driver.ageBilling(database.url, domain, 1.1)));
      await vi.waitFor(async () => {
        for (const shop of all) expect(await shop.maximums()).toEqual(LARGE);
      }, WAIT);
      await sleep(1000);
      const times = partners.requests.slice(start).map(({ at }) => at);
      expect(times.length).toBe(all.length);
      const most = times.map((from) => times.filter((at) => at >= from && at < from + 1000).length);
      expect(Math.max(...most)).toBeLessThanOrEqual(3);
    } finally {
      await second.crash();
    }
  });

  it("reads the plan again at the end of a trial", async () => {
    const shop = await shopWith(trial("tiny", new Date(Date.now() + 3000).toISOString()));
    expect(await shop.billing()).toMatchObject({ state: "trial" });
    shop.select(active("tiny"));
    await vi.waitFor(
      async () => expect(await shop.billing()).toMatchObject({ state: "active" }),
      WAIT,
    );
  });

  it("learns the plan of a store that installed the app before the settings", async () => {
    const shop = newShop();
    await server.crash();
    const off = { SHOPIFY_PAID_APP: "", SHOPIFY_PARTNER_ID: "" };
    await server.start({ ...off, SHOPIFY_PARTNER_TOKEN: "", SHOPIFY_PLANS: "" });
    await shop.open();
    expect(await shop.billing()).toEqual({ state: "off" });
    shop.select(active("tiny"));
    await server.crash();
    await server.start();
    await vi.waitFor(async () => expect(await shop.maximums()).toEqual(TINY), WAIT);
  });
});

describe("a store with a custom app", () => {
  const MAXIMUMS = { name: "Agreed", maxProducts: 7, maxSearches: 70 };
  const agree = async (shop: BillingShop) =>
    expect(await server.changePlan("set", await shop.id(), "Agreed", "7", "70")).toMatchObject({
      code: 0,
    });

  it("has no billing, and keeps the plan of the operator", async () => {
    const shop = newShop();
    await shop.open(CUSTOM);
    await agree(shop);
    await shop.open(CUSTOM);
    await sleep(2000);
    expect(await shop.billing(CUSTOM)).toEqual({ state: "off" });
    expect(await shop.maximums(CUSTOM)).toEqual(MAXIMUMS);
    expect(shop.questions()).toEqual([]);
  });

  it("pays in Shopify from the day when it also has the paid app", async () => {
    const shop = newShop();
    await shop.open(CUSTOM);
    await agree(shop);
    // Without an answer, the server does not know if the merchant has a plan.
    partners.fault = (response) => response.destroy();
    await shop.open();
    expect(await shop.maximums()).toEqual(MAXIMUMS);
    partners.fault = undefined;
    shop.select(active("large"));
    await shop.open();
    for (const app of [PAID, CUSTOM]) {
      expect(await shop.billing(app)).toMatchObject({ state: "active", plan: "Large" });
      expect(await shop.maximums(app)).toEqual(LARGE);
    }

    expect((await server.uninstall(shop.domain)).status).toBe(200);
    expect(await shop.billing(CUSTOM)).toEqual({ state: "off" });
    await agree(shop);
    await shop.open(CUSTOM);
    expect(await shop.maximums(CUSTOM)).toEqual(MAXIMUMS);
  });
});

it("tells a viewer, and a person who signed in outside of Shopify", async () => {
  const shop = await shopWith(active("large"));
  await shop.addViewer();
  const expected = await shop.billing();
  expect(expected).toMatchObject({ state: "active", plan: "Large", url: shop.url });
  expect(await shop.billing(PAID, VIEWER)).toEqual(expected);

  const email = "agency@example.com";
  const body = JSON.stringify({ email, role: "viewer" });
  const invited = await server.asMerchant(shop.domain, "/v1/people", { method: "POST", body });
  expect(invited.status).toBe(201);
  const send = (path: string, data: object) =>
    fetch(server.url + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: server.url },
      body: JSON.stringify(data),
    });
  expect((await send("/auth/link", { email })).status).toBe(202);
  await vi.waitUntil(() => mail.mails.length > 0, WAIT);
  const token = /#sign-in=([\w-]+)/.exec(mail.mails.at(-1)?.text ?? "")?.[1];
  const session = await send("/auth/session", { token });
  const cookie = session.headers.get("set-cookie")?.split(";")[0] ?? "";
  const ask = (headers: Record<string, string>) =>
    fetch(`${server.url}/v1/billing`, { headers: { "primrow-store": "", ...headers } });
  const answer = await ask({ cookie, "primrow-store": await shop.id() });
  expect(await answer.json()).toEqual(expected);
  expect((await ask({})).status).toBe(401);
});

it("does not start with wrong settings, and shows no value", async () => {
  const good = billingSettings();
  const wrong: [string, Record<string, string>][] = [
    ["SHOPIFY_PARTNER_ID", { SHOPIFY_PARTNER_ID: "" }],
    ["SHOPIFY_PAID_APP", { SHOPIFY_PAID_APP: "hidden-app" }],
    ["SHOPIFY_PLANS", { SHOPIFY_PLANS: "hidden:Hidden:many:1" }],
  ];
  for (const [name, settings] of wrong) {
    const one = await makeServer({ ...good, ...settings });
    const error = await one.start().then(
      () => "it started",
      ({ message }: Error) => message,
    );
    await one.crash();
    expect(error).toContain(`Invalid configuration\n${name}:`);
    expect(error).not.toMatch(/hidden/i);
  }
});

describe("the page", () => {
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

  const note = () => page.getByRole("note", { name: "Your plan" });
  const inReports = () => page.getByRole("group", { name: "Your plan" });
  const dayOf = (time: string) => new Date(time).toLocaleDateString("en-GB", { dateStyle: "long" });
  async function openReports({ domain }: BillingShop, user = OWNER) {
    await openInShopify(page, server, domain, user);
    await page.getByRole("button", { name: "Reports", exact: true }).click();
    await inReports().waitFor();
  }
  /** Only the full window can show the page of Shopify, and not the frame of the app. */
  async function expectLink(part: ReturnType<typeof note>, name: string, url: string) {
    const link = part.getByRole("link", { name });
    await link.waitFor();
    expect([await link.getAttribute("href"), await link.getAttribute("target")]).toEqual([
      url,
      "_top",
    ]);
  }

  it("leads a merchant without a plan to the plans, and comes back with the plan", async () => {
    const shop = newShop();
    await openReports(shop);
    await note().filter({ hasText: "Your store has no plan." }).waitFor();
    await inReports().filter({ hasText: "Your store has no plan." }).waitFor();
    await expectLink(note(), "Select a plan", shop.url);
    await expectLink(inReports(), "Select a plan", shop.url);

    const endsAt = inDays(14);
    shop.select(trial("large", endsAt));
    await page.reload();
    const facts = inReports().filter({ hasText: `last day of your trial is ${dayOf(endsAt)}` });
    await facts.getByText("Your plan is Large, for 500 products and 9,000 searches").waitFor();
    await expectLink(inReports(), "Change the plan", shop.url);
    expect(await note().count()).toBe(0);
  });

  it("tells that a smaller plan comes, and that a plan ends", async () => {
    const renewsAt = inDays(8);
    const shop = await shopWith({
      ...active("large", renewsAt),
      pendingUpdate: { items: [{ handle: "tiny" }] },
    });
    await openReports(shop);
    await inReports()
      .getByText(`Your plan changes to Tiny on ${dayOf(renewsAt)}.`)
      .waitFor();
    expect(await note().count()).toBe(0);

    shop.select(cancelled(active("large", renewsAt)));
    await page.reload();
    const text = `Your plan Large is cancelled. Its last day is ${dayOf(renewsAt)}.`;
    await note().getByText(text).waitFor();
    await expectLink(note(), "Select a plan", shop.url);
    await inReports()
      .getByText(`Its last day is ${dayOf(renewsAt)}.`)
      .waitFor();
  });

  it("links to the plans near a maximum, and shows one note at most", async () => {
    const shop = await shopWith(active("tiny"));
    await database.run(
      `insert into store_usage values
         ('${await shop.id()}', date_trunc('month', now() at time zone 'UTC')::date, 9, 0, 0)`,
    );
    await openReports(shop);
    await note().filter({ hasText: "9 of the 10 searches" }).waitFor();
    expect(await note().textContent()).not.toContain("operates this Primrow server");
    await expectLink(note(), "Change the plan", shop.url);

    shop.select(cancelled(active("tiny")));
    await page.reload();
    await note().filter({ hasText: "Your plan Tiny is cancelled." }).waitFor();
    expect(await note().count()).toBe(1);
  });

  it("shows a viewer the same facts without a link", async () => {
    const shop = newShop();
    await shop.open();
    await shop.addViewer();
    await openReports(shop, VIEWER);
    await note().filter({ hasText: "Your store has no plan." }).waitFor();
    await inReports().filter({ hasText: "Your store has no plan." }).waitFor();
    // The page knows the role now.
    await page.getByText("You can only read here.").first().waitFor();
    expect(await page.getByRole("link", { name: "Select a plan" }).count()).toBe(0);
  });

  it("does not call a plan absent when Shopify did not tell it", async () => {
    partners.fault = (response) => response.destroy();
    const shop = newShop();
    await openReports(shop);
    await inReports().filter({ hasText: "Shopify did not tell your plan yet." }).waitFor();
    await expectLink(inReports(), "See the plans", shop.url);
    expect(await note().count()).toBe(0);
  });
});
