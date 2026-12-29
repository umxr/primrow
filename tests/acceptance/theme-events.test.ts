// UMA-315: the theme tells Primrow the searches and the clicks, but only while the shopper permits it.
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { isSafari, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";
import { startTheme, type Theme } from "./theme.ts";

const WAIT = { timeout: 5000 };
const TITLES = ["Linen shirt", "Linen shirt blue", "Linen shirt green", "Wool hat"];
const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: TITLES.map((title, at) => ({
    id: at + 1,
    title,
    vendor: "Example",
    variants: [{ value: "One", price: 10 + at }],
  })),
  collections: [],
};

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let store: Shop;
let browser: Browser;
let theme: Theme;
let shop: Awaited<ReturnType<typeof startTheme>>;

beforeAll(async () => {
  let engine: { url: string };
  [database, engine, shopify, browser] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
    startBrowser(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  store = await installShop(server, shopify, "theme-events.myshopify.com", STORE);
  const isReady = async () => {
    const answer = await store.search("search", { q: "linen" });
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as { total: number }).total).toBe(3);
  };
  await vi.waitFor(isReady, { timeout: 30_000, interval: 200 });
  const draft = await store.send("PUT", "rules/draft", {
    rules: [],
    redirects: [{ queries: ["delivery"], url: "/pages/delivery" }],
  });
  const { version } = (await draft.json()) as { version: number };
  expect((await store.send("POST", "rules/publish", { version })).status).toBe(200);
  const isPublished = async () =>
    expect(await store.get("search", { q: "delivery" })).toHaveProperty("redirect");
  await vi.waitFor(isPublished, { timeout: 30_000, interval: 200 });

  theme = {
    connection: { url: server.url, key: store.publicKey },
    products: TITLES.map((title) => ({ handle: "shopify", title, price: 100 })),
    collections: { all: 0 },
    country: "GB",
    language: "en",
    root: "/",
    settings: { limit: 2 },
    layout: `<html><head></head><body>
      <form action="/search"><input name="q" aria-label="Search"></form>{embed}{block}
    </body></html>`,
  };
  shop = await startTheme(theme);
}, 120_000);
afterAll(async () => {
  await Promise.all([browser?.close(), shop?.close(), server?.crash(), shopify?.close()]);
  await database?.stop();
});

let context: BrowserContext;
let page: Page;
let errors: string[];
/** The requests with events, also those that Primrow refuses. */
let sent: string[];
beforeEach(async () => {
  [errors, sent] = [[], []];
  await database.run("delete from event");
  context = await browser.newContext();
  context.setDefaultTimeout(WAIT.timeout);
  context.on("request", (one) => {
    if (one.url().startsWith(`${server.url}/v1/events`)) sent.push(one.postData() ?? "");
  });
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

/**
 * The part of Shopify on each page. It loads the answer of the shopper only when a script asks for
 * it, and it keeps the answer for the next page.
 */
const addShopify = (isAllowed: boolean, designMode = false) =>
  context.addInitScript(
    ([isAllowed, designMode]) => {
      if (!localStorage.getItem("answer")) localStorage.setItem("answer", String(isAllowed));
      const analyticsProcessingAllowed = () => localStorage.getItem("answer") === "true";
      const Shopify = {
        designMode,
        loadFeatures(features: { name: string }[], done: (error?: Error) => void) {
          if (features[0]?.name !== "consent-tracking-api") return done(new Error("Unknown"));
          setTimeout(() => {
            Object.assign(Shopify, { customerPrivacy: { analyticsProcessingAllowed } });
            done();
          }, 50);
        },
      };
      Object.assign(window, { Shopify });
    },
    [isAllowed, designMode],
  );
/** The shopper changes the answer in the banner of the shop. */
const answer = (analyticsAllowed: boolean) =>
  page.evaluate((analyticsAllowed) => {
    localStorage.setItem("answer", String(analyticsAllowed));
    const detail = { analyticsAllowed };
    document.dispatchEvent(new CustomEvent("visitorConsentCollected", { detail }));
  }, analyticsAllowed);
/** Shopify needs some time for its script, and a page that closes earlier loses its events. */
const waitForShopify = () => page.waitForFunction("window.Shopify?.customerPrivacy");
/** What the browser of the shopper keeps for Primrow. */
const kept = () =>
  page.evaluate(() => Object.keys(localStorage).filter((name) => name.startsWith("primrow")));

/** Makes the visit in the browser older. */
const age = (minutes: number) =>
  page.evaluate((minutes) => {
    const visit = JSON.parse(localStorage.getItem("primrow:session") ?? "");
    visit.time -= minutes * 60_000;
    localStorage.setItem("primrow:session", JSON.stringify(visit));
  }, minutes);

const search = async (words: string, more = "") => {
  await page.goto(`${shop.url}/search?q=${encodeURIComponent(words)}${more}`);
  await page.locator("[data-state=ready]").waitFor();
};
const product = (title: string) => page.getByRole("link", { name: title, exact: true });

type Line = Record<string, unknown> & { id: string; session: string };
async function lines(): Promise<Line[]> {
  const rows = await database.run(
    "select json_strip_nulls(to_json(event)) from event order by at, type desc",
  );
  return rows
    .split("\n")
    .filter(Boolean)
    .map((row) => JSON.parse(row));
}
const waitForLines = (count: number) =>
  vi.waitFor(async () => {
    const all = await lines();
    expect(all).toHaveLength(count);
    return all;
  }, WAIT);
/** Lets a wrong script show its fault, such as an event without consent. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 500));

it("tells a search one time, and each click with its place on all pages", async () => {
  await addShopify(true);
  await search("Linen");
  const [first] = await waitForLines(1);
  expect(first).toMatchObject({ type: "search", text: "linen", locale: "en", total: 3 });
  expect(first).toMatchObject({ market_id: gid("Market", 1) });

  // The next page, a different order and the same text are the same search.
  await page.getByRole("link", { name: "Next" }).click();
  const titles = await vi.waitFor(async () => {
    const all = await page.locator("[data-part=products] h3").allTextContents();
    expect(all).toHaveLength(1);
    return all.map((one) => one.trim());
  }, WAIT);
  await product(titles[0] ?? "").click();
  await page.waitForURL(/\/products\//);
  await search("linen ", "&sort=price_asc");
  await product("Linen shirt blue").click({ modifiers: ["ControlOrMeta"] });
  const [, second, third] = await waitForLines(3);
  const { id, session } = first as Line;
  const click = { type: "click", search_id: id, session };
  const last = gid("Product", TITLES.indexOf(titles[0] ?? "") + 1);
  expect(second).toMatchObject({ ...click, product_id: last, position: 3 });
  expect(third).toMatchObject({ ...click, product_id: gid("Product", 2), position: 2 });
  expect(sent).toHaveLength(3);
  // The pixel of the cart and the orders needs both.
  const visit = await page.evaluate(() => localStorage.getItem("primrow:session"));
  expect(JSON.parse(visit ?? "")).toMatchObject({ id: session, country: "GB" });
});

it("tells nothing before the consent, and forgets the visit after it ends", async () => {
  await addShopify(false);
  await search("linen");
  await page.getByRole("link", { name: "Next" }).click();
  await page.getByRole("link", { name: "Previous" }).click();
  await product("Linen shirt").waitFor();
  await pause();
  expect([sent, await kept()]).toEqual([[], []]);

  await answer(true);
  const [first] = await waitForLines(1);
  expect(first).toMatchObject({ type: "search", text: "linen", total: 3 });
  expect(await kept()).toEqual(["primrow:session"]);

  await answer(false);
  expect(await kept()).toEqual([]);
  await product("Linen shirt").click();
  await page.waitForURL(/\/products\//);
  await search("wool");
  await pause();
  expect([sent.length, await kept()]).toEqual([1, []]);

  await answer(true);
  const [, second] = await waitForLines(2);
  expect(second?.session).not.toBe(first?.session);
});

it("forgets the actions before a refusal", async () => {
  await addShopify(false);
  await search("linen");
  await waitForShopify();
  await answer(false);
  await answer(true);
  await pause();
  expect(sent).toEqual([]);
  await product("Linen shirt").click();
  expect((await waitForLines(2)).map(({ type }) => type)).toEqual(["search", "click"]);
});

it("forgets an old visit on the next page, and each visit without the consent", async () => {
  await addShopify(true);
  for (const change of [
    () => age(31),
    // The shopper took it back on a page without a block, so no script of Primrow got the event.
    () => page.evaluate(() => localStorage.setItem("answer", "false")),
  ]) {
    await search("linen");
    await vi.waitFor(async () => expect(await kept()).toEqual(["primrow:session"]), WAIT);
    await change();
    await page.goto(`${shop.url}/collections/all`);
    await vi.waitFor(async () => expect(await kept()).toEqual([]), WAIT);
  }
});

it("forgets the visit also on a page without a search", async () => {
  await addShopify(true);
  await search("linen");
  await waitForLines(1);
  await page.goto(`${shop.url}/collections/all`);
  await page.locator("[data-state=ready]").waitFor();
  expect(await kept()).toEqual(["primrow:session"]);
  await answer(false);
  await vi.waitFor(async () => expect(await kept()).toEqual([]), WAIT);
  await pause();
  expect(sent).toHaveLength(1);
});

it("starts a new visit after 30 minutes without an action", async () => {
  await addShopify(true);
  await search("linen");
  await waitForLines(1);
  await age(29);
  await search("wool");
  const [first, second] = await waitForLines(2);
  expect(second?.session).toBe(first?.session);
  // The last search made the visit longer.
  await age(29);
  await search("hat");
  expect((await waitForLines(3))[2]?.session).toBe(first?.session);
  await age(31);
  await search("linen");
  const [, , , third] = await waitForLines(4);
  expect(third).toMatchObject({ type: "search", text: "linen" });
  expect(third?.session).not.toBe(first?.session);

  // A different script can use the same name.
  for (const [at, wrong] of [
    '{"time":"now"}',
    `{"id":"1","time":${Date.now()},"searches":{}}`,
  ].entries()) {
    await page.evaluate((wrong) => localStorage.setItem("primrow:session", wrong), wrong);
    await search("wool");
    await waitForLines(5 + at);
  }
});

it("tells a suggestion that the shopper opens, but not each text of the field", async () => {
  await addShopify(true);
  await page.goto(`${shop.url}/collections/all`);
  await page.getByLabel("Search").fill("wool");
  const options = page.getByRole("option");
  await options.filter({ hasText: "Wool hat" }).waitFor();
  await page.getByLabel("Search").fill("linen");
  await options.filter({ hasText: "Linen shirt blue" }).waitFor();
  await pause();
  expect(sent).toEqual([]);
  await options.nth(1).getByRole("link").click();
  await page.waitForURL(/\/products\//);
  const [first, second] = await waitForLines(2);
  // Without the number of products, because Primrow does not count them for a suggestion.
  expect(first).toMatchObject({ type: "search", text: "linen", locale: "en" });
  expect(first).not.toHaveProperty("total");
  expect(second).toMatchObject({ type: "click", search_id: first?.id, position: 2 });

  // With the keys. The text is known now.
  await page.goto(`${shop.url}/collections/all`);
  await page.getByLabel("Search").pressSequentially("linen");
  await options.first().waitFor();
  await waitForShopify();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/products\//);
  const [, , third] = await waitForLines(3);
  expect(third).toMatchObject({ type: "click", search_id: first?.id, position: 1 });

  // The page with all results is a search with a number of products.
  await search("linen");
  const [, , , last] = await waitForLines(4);
  expect(last).toMatchObject({ type: "search", text: "linen", total: 3 });
});

it("tells the text of the list, and not a newer text of the field", async () => {
  await addShopify(true);
  await context.route("**/v1/autocomplete?*q=linen*", () => {});
  await page.goto(`${shop.url}/collections/all`);
  await page.getByLabel("Search").fill("wool");
  const hat = page.getByRole("option").first().getByRole("link");
  await hat.waitFor();
  await waitForShopify();
  await page.getByLabel("Search").fill("linen");
  // The second click of a fast shopper is not a new action.
  await hat.dblclick({ modifiers: ["ControlOrMeta"] });
  await pause();
  const [first, second, ...others] = await lines();
  expect(first).toMatchObject({ type: "search", text: "wool" });
  expect(second).toMatchObject({ type: "click", product_id: gid("Product", 4) });
  expect(others).toEqual([]);
});

it("tells only the clicks that open a product, also with a card of the theme", async () => {
  await addShopify(true);
  const { layout } = theme;
  theme.layout = layout.replace(
    "{block}",
    `<template id="primrow-card"><li>
      <a data-field="link"><b data-field="title"></b></a> <a href="#later">Later</a>
    </li></template>{block}`,
  );
  try {
    await search("wool");
    await waitForShopify();
    await page.getByRole("link", { name: "Later" }).click();
    await product("Wool hat").click();
    await page.waitForURL(/\/products\//);
  } finally {
    theme.layout = layout;
  }
  await pause();
  expect((await lines()).map(({ type }) => type)).toEqual(["search", "click"]);
});

// The middle button of the WebKit of the tests opens the link in the same tab, also without Primrow.
it.skipIf(isSafari)(
  "tells one click for each product that the shopper opens in a new tab",
  async () => {
    await addShopify(true);
    await search("linen");
    await waitForLines(1);
    // The menu of the right button can also copy the link.
    await product("Linen shirt").click({ button: "right" });
    await page.keyboard.press("Escape");
    await product("Linen shirt").click({ button: "middle" });
    await page.getByLabel("Search").fill("wool");
    const hat = page.getByRole("option").first().getByRole("link");
    await hat.click({ button: "right" });
    await hat.click({ button: "middle" });
    await waitForLines(4);
    await pause();
    const clicks = (await lines()).filter(({ type }) => type === "click");
    expect(clicks.map(({ product_id }) => product_id)).toEqual([
      gid("Product", 1),
      gid("Product", 4),
    ]);
  },
);

it("does not tell a search with a filter, a redirect or a collection", async () => {
  await addShopify(true);
  // The number of products would be wrong for this text.
  await search("linen", "&filter.vendor=Nobody");
  await pause();
  await page.goto(`${shop.url}/search?q=delivery`);
  await page.waitForURL(/\/pages\/delivery/);
  await page.goto(`${shop.url}/collections/all`);
  await page.locator("[data-state=ready]").waitFor();
  await pause();
  await product("Linen shirt").click();
  await page.waitForURL(/\/products\//);
  await pause();
  expect(sent).toEqual([]);
});

it.each([
  ["in the theme editor", () => addShopify(true, true)],
  ["without the consent script of Shopify", async () => {}],
  [
    "when the browser keeps no data",
    async () => {
      await addShopify(true);
      await context.addInitScript(() => {
        Storage.prototype.setItem = () => {
          throw new DOMException("Full", "QuotaExceededError");
        };
      });
    },
  ],
  [
    "when the browser forbids each access to its storage",
    async () => {
      await addShopify(true);
      await context.addInitScript(() => {
        const get = () => {
          throw new DOMException("Forbidden", "SecurityError");
        };
        Object.defineProperty(window, "localStorage", { get });
        const customerPrivacy = { analyticsProcessingAllowed: () => true };
        Object.assign(window, { Shopify: { customerPrivacy } });
        const detail = { analyticsAllowed: false };
        const event = () => new CustomEvent("visitorConsentCollected", { detail });
        setTimeout(() => document.dispatchEvent(event()), 300);
      });
    },
  ],
  [
    "when the browser blocks the script",
    async () => {
      await addShopify(true);
      await context.route("**/primrow-events.js*", (route) => route.abort());
    },
  ],
])("operates and tells nothing %s", async (_, prepare) => {
  await prepare();
  await search("linen");
  await pause();
  await product("Linen shirt").click();
  await page.waitForURL(/\/products\//);
  await pause();
  expect(sent).toEqual([]);
});

it("operates when Primrow does not accept the events", async () => {
  await addShopify(true);
  await context.route("**/v1/events*", (route) => route.fulfill({ status: 503 }));
  await search("linen");
  await vi.waitFor(() => expect(sent).toHaveLength(1), WAIT);
  await product("Linen shirt").click();
  await page.waitForURL(/\/products\//);
});

it("does not send an event again after the limit of the store", async () => {
  await addShopify(true);
  await context.route("**/v1/events*", (route) =>
    route.fulfill({ status: 429, headers: { "retry-after": "1" }, json: { error: "Too many" } }),
  );
  await search("linen");
  await vi.waitFor(() => expect(sent).toHaveLength(1), WAIT);
  // The browser and the script both know the time after which a new attempt is permitted.
  await page.waitForTimeout(2500);
  await search("linen");
  await pause();
  expect(sent).toHaveLength(1);
});
