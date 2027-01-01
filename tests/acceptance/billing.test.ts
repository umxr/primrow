// A merchant pays for a plan in Shopify, and Primrow shows it. The stop of a store without a plan is in
// billing-stop.test.ts. All plans are invented.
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
  /** The time of the last answer that the server saved. Null before the first one. */
  readBillingTime(databaseUrl: string, shop: string): Promise<Date | null>;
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

/** What the API tells of it. The time is the one at which the search stops or stopped. */
const NO_PLAN = { state: "none", stopsAt: expect.any(String) };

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
    expect(await shop.billing()).toEqual({ ...NO_PLAN, isStopped: true, url });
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
    expect(await shop.billing()).toEqual({ ...NO_PLAN, isStopped: false, url });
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
    expect(await shop.billing()).toEqual({ ...NO_PLAN, isStopped: true, url: shop.url });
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

describe("a plan with a different shape", () => {
  const sms = { handle: "sms_sent" };

  it("finds the plan between the other items", async () => {
    const shop = await shopWith({
      ...active("large"),
      items: [sms, { handle: null }, { handle: "large" }],
      pendingUpdate: { items: [{ handle: "large" }, sms] },
    });
    const expected = { state: "active", plan: "Large", renewsAt: expect.any(String) };
    expect(await shop.billing()).toEqual({ ...expected, url: shop.url });
    expect(await shop.maximums()).toEqual(LARGE);
  });

  it("is a trial while Shopify tells the end of one", async () => {
    const endsAt = inDays(5);
    const shop = await shopWith({ ...active("large"), trialEndsAt: endsAt });
    const expected = { state: "trial", plan: "Large", endsAt, url: shop.url };
    expect(await shop.billing()).toEqual(expected);
  });

  it("is no trial after the end of the trial", async () => {
    const renewsAt = inDays(5);
    const later = { ...active("large", renewsAt), trialEndsAt: inDays(-10) };
    const shop = await shopWith(later);
    const { url } = shop;
    expect(await shop.billing()).toEqual({ state: "active", plan: "Large", renewsAt, url });
    shop.select(cancelled(later));
    await shop.open();
    const ending = { state: "ending", plan: "Large", endsAt: renewsAt, url };
    expect(await shop.billing()).toEqual(ending);
  });

  it("is active without a date when it has no trial and no cycle", async () => {
    const shop = await shopWith({ ...active("tiny"), currentBillingCycle: null });
    expect(await shop.billing()).toEqual({ state: "active", plan: "Tiny", url: shop.url });
    expect(await shop.maximums()).toEqual(TINY);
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
    ["no items", data({ activeSubscription: { ...active("tiny"), items: [] } })],
    [
      "a number as the handle",
      data({
        activeSubscription: { ...active("tiny"), items: [{ handle: "tiny" }, { handle: 5 }] },
      }),
    ],
    ["an item without a handle", data({ activeSubscription: { ...active("tiny"), items: [{}] } })],
    [
      "no items in the next plan",
      data({ activeSubscription: { ...active("tiny"), pendingUpdate: { items: [] } } }),
    ],
    [
      "a cancelled plan without an end",
      data({ activeSubscription: { ...cancelled(active("tiny")), currentBillingCycle: null } }),
    ],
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
    const types = ["no answer", "429", "an empty plan"];
    for (const [name, fault] of faults.filter(([name]) => types.includes(name))) {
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
    partners.fault = (response) => response.writeHead(303, { location }).end();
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

  it("limits the reads when one shop opens the app many times", async () => {
    const busy = await shopWith(active("large"));
    await busy.billing();
    const other = newShop();
    other.select(active("tiny"));
    const start = partners.requests.length;
    const before = busy.questions().length;
    await Promise.all(Array.from({ length: 30 }, () => busy.open()));
    await other.open();
    expect(await other.billing()).toMatchObject({ state: "active", plan: "Tiny" });
    await busy.billing();
    // The openings that come while a read waits share it.
    expect(busy.questions().length - before).toBeLessThan(10);
    const times = partners.requests.slice(start).map(({ at }) => at);
    const most = times.map((from) => times.filter((at) => at >= from && at < from + 1000).length);
    expect(Math.max(...most)).toBeLessThanOrEqual(2);
  });

  it("stops immediately, also while an opening waits for a plan", async () => {
    const shop = await shopWith(active("large"));
    await shop.billing();
    partners.fault = () => {};
    await shop.open();
    const start = performance.now();
    expect(await server.stop()).toBe(0);
    expect(performance.now() - start).toBeLessThan(2500);
    await server.start();
  });

  const endAccess = ({ domain }: BillingShop) =>
    database.run(
      `update shopify_installation set access_expires_at = now() where shop = '${domain}'`,
    );

  it("saves the new tokens that Shopify gives during a stop", async () => {
    const shop = await shopWith(active("large"));
    await shop.billing();
    await endAccess(shop);
    shop.source.refreshMs = 1000;
    await driver.ageBilling(database.url, shop.domain, 7);
    await vi.waitUntil(() => shop.source.refreshes > 0, WAIT);
    expect(await server.stop()).toBe(0);
    const question = `select access_expires_at > now() from shopify_installation
      where shop = '${shop.domain}'`;
    expect((await database.run(question)).trim()).toBe("t");
    await server.start();
  });

  it("continues with the next store when Shopify gives no new token", async () => {
    const slow = await shopWith(active("large"));
    const next = await shopWith(active("large"));
    await next.billing();
    await endAccess(slow);
    slow.source.refreshMs = 30_000;
    next.select(active("tiny"));
    await driver.ageBilling(database.url, slow.domain, 9);
    await vi.waitUntil(() => slow.source.refreshes > 0, WAIT);
    await driver.ageBilling(database.url, next.domain, 8);
    await vi.waitFor(async () => expect(await next.maximums()).toEqual(TINY), {
      ...WAIT,
      timeout: 10_000,
    });
  });

  it("reads the plan again at the end of a trial", async () => {
    // It is before the next regular read.
    const shop = await shopWith(trial("tiny", inDays(3 / 24)));
    expect(await shop.billing()).toMatchObject({ state: "trial" });
    shop.select(active("tiny"));
    await driver.ageBilling(database.url, shop.domain, 2);
    await sleep(1500);
    expect(await shop.billing()).toMatchObject({ state: "trial" });
    await driver.ageBilling(database.url, shop.domain, 1.1);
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

    const questions = shop.questions().length;
    await shop.open(CUSTOM);
    await sleep(1500);
    expect(shop.questions().length, "the custom app has no plan").toBe(questions);

    // Nobody pays for the maximums of Shopify after the uninstall.
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    expect(await shop.billing(CUSTOM)).toEqual({ state: "off" });
    expect(await shop.maximums(CUSTOM)).toBeUndefined();
    await agree(shop);
    await shop.open(CUSTOM);
    expect(await shop.maximums(CUSTOM)).toEqual(MAXIMUMS);
  });

  it("keeps the plan of the operator when the paid app goes before its first answer", async () => {
    const shop = newShop();
    await shop.open(CUSTOM);
    await agree(shop);
    partners.fault = (response) => response.destroy();
    await shop.open();
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    expect(await shop.maximums(CUSTOM)).toEqual(MAXIMUMS);
  });

  it("ignores an answer that comes after the uninstall of the paid app", async () => {
    const shop = newShop();
    await shop.open(CUSTOM);
    shop.select(active("large"));
    await shop.open();
    await shop.billing();
    let held: ServerResponse | undefined;
    partners.fault = (response) => {
      held = response;
    };
    await shop.open();
    await vi.waitUntil(() => held, WAIT);
    expect((await server.uninstall(shop.domain)).status).toBe(200);
    await agree(shop);
    held?.writeHead(200, { "content-type": "application/json" });
    held?.end('{"data":{"activeSubscription":null}}');
    await sleep(1000);
    expect(await shop.maximums(CUSTOM)).toEqual(MAXIMUMS);

    // The new installation does not know the plan of the earlier one.
    partners.fault = (response) => response.destroy();
    await shop.open();
    expect(await shop.billing()).toEqual({ state: "unknown", url: shop.url });
  });

  it("does not show the plan of one app for a different one", async () => {
    const shop = newShop();
    await shop.open(CUSTOM);
    shop.select(active("large"));
    await shop.open();
    expect(await shop.billing()).toMatchObject({ state: "active", plan: "Large" });
    const different = await makeServer({ ...billingSettings(), SHOPIFY_PAID_APP: CUSTOM.id });
    partners.fault = (response) => response.destroy();
    await different.start();
    try {
      expect((await different.of(CUSTOM).openApp(shop.domain)).status).toBe(200);
      const answer = await different.of(CUSTOM).asMerchant(shop.domain, "/v1/billing");
      expect(await answer.json()).toEqual({
        state: "unknown",
        url: shop.url.replace(PAID.id, CUSTOM.id),
      });
    } finally {
      await different.crash();
    }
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
  async function openPage(timezoneId: string) {
    context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId });
    page = await context.newPage();
    page.setDefaultTimeout(5000);
    errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
  }
  beforeEach(() => openPage("Europe/London"));
  afterEach(async () => {
    await context.close();
    expect(errors).toEqual([]);
  });

  const note = () => page.getByRole("note", { name: "Your plan" });
  const inReports = () => page.getByRole("group", { name: "Your plan" });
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
    await note().filter({ hasText: "as soon as your store has a plan" }).waitFor();
    await inReports().filter({ hasText: "as soon as your store has a plan" }).waitFor();
    await expectLink(note(), "Select a plan", shop.url);
    await expectLink(inReports(), "Select a plan", shop.url);

    shop.select(trial("large", "2040-01-11T00:00:00Z"));
    await page.reload();
    const facts = inReports().filter({ hasText: "Your trial ends on 11 Jan 2040, 00:00." });
    await facts.getByText("Your plan is Large, for 500 products and 9,000 searches").waitFor();
    await expectLink(inReports(), "Change the plan", shop.url);
    expect(await note().count()).toBe(0);
  });

  it("tells that a smaller plan comes, and that a plan ends", async () => {
    // London has summer time then.
    const renewsAt = "2040-07-11T00:00:00Z";
    const shop = await shopWith({
      ...active("large", renewsAt),
      pendingUpdate: { items: [{ handle: "tiny" }] },
    });
    await openReports(shop);
    await inReports().getByText("Your plan changes to Tiny on 11 Jul 2040, 01:00.").waitFor();
    expect(await note().count()).toBe(0);

    shop.select(cancelled(active("large", renewsAt)));
    await page.reload();
    const text = "Your plan Large is cancelled. It ends on 11 Jul 2040, 01:00.";
    await note().getByText(text).waitFor();
    await expectLink(note(), "Select a plan", shop.url);
    await inReports().getByText(text).waitFor();
  });

  it.each([
    ["America/New_York", "10 Jan 2040, 19:00"],
    ["Asia/Tokyo", "11 Jan 2040, 09:00"],
  ])("tells the end in the time of the person in %s", async (timezoneId, time) => {
    await context.close();
    await openPage(timezoneId);
    const shop = await shopWith(trial("large", "2040-01-11T00:00:00Z"));
    await openReports(shop);
    await inReports().getByText(`Your trial ends on ${time}.`).waitFor();
  });

  it("does not send a merchant to the operator when it cannot read the plan", async () => {
    const shop = await shopWith(active("tiny"));
    await database.run(
      `insert into store_usage values
         ('${await shop.id()}', date_trunc('month', now() at time zone 'UTC')::date, 9, 0, 0)`,
    );
    await context.route("**/v1/billing", (route) => route.fulfill({ status: 500, json: {} }));
    await openReports(shop);
    await note().filter({ hasText: "9 of the 10 searches" }).waitFor();
    expect(await note().textContent()).not.toContain("operates this Primrow server");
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
    await note().filter({ hasText: "as soon as your store has a plan" }).waitFor();
    await inReports().filter({ hasText: "as soon as your store has a plan" }).waitFor();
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
