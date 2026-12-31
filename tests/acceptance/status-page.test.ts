// UMA-385: when the search is slow or stops, a merchant sees it on a page of a different server.
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { startBrowser } from "./browser.ts";
import { startSite } from "./site-server.ts";

const TIMEOUT = 5000;

let site: Awaited<ReturnType<typeof startSite>>;
let browser: Browser;
beforeAll(async () => {
  [site, browser] = await Promise.all([startSite(), startBrowser()]);
}, 120_000);
afterAll(async () => {
  await Promise.all([site?.stop(), browser?.close()]);
});

let context: BrowserContext;
let page: Page;
let faults: string[];
/** What Caddy answers at /status/now. infra/demo/test.sh examines the real one. */
let now: (route: Route) => Promise<void>;
beforeEach(async () => {
  faults = [];
  now = ready();
  await start();
});
afterEach(async () => {
  await context.close();
  expect(faults).toEqual([]);
});

async function start(options: Parameters<Browser["newContext"]>[0] = {}) {
  await context?.close();
  context = await browser.newContext(options);
  page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT);
  page.on("pageerror", (error) => faults.push(error.message));
  // The browser writes here when the page breaks its own Content-Security-Policy.
  page.on("console", (one) => {
    if (one.text().includes("Content Security Policy")) faults.push(one.text());
  });
  await page.route("**/status/now", (route) => now(route));
  await page.clock.install();
}
const open = () => page.goto(`${site.url}status/`);

type Part = "up" | "down";
const answer =
  (database: Part, search: Part, ms = 40) =>
  (route: Route) => {
    const isReady = database === "up" && search === "up";
    return route.fulfill({
      status: isReady ? 200 : 503,
      headers: { "x-answer-ms": String(ms) },
      json: { ready: isReady, dependencies: { database, search } },
    });
  };
const ready = () => answer("up", "up");
const shows = (text: string) => page.getByRole("status").filter({ hasText: text }).waitFor();

it("tells that Primrow operates, and when it looked", async () => {
  await page.clock.setFixedTime(new Date(2027, 0, 4, 14, 2));
  await open();
  await shows("Primrow operates");
  expect(await page.getByRole("main").textContent()).toMatch(/Last check: (14:02|2:02)/);
});

it("shows a stop and its end while the page stays open", async () => {
  await open();
  await shows("Primrow operates");
  // Caddy gives this answer without a body.
  now = (route) => route.fulfill({ status: 502 });
  await page.clock.runFor(30_000);
  await shows("Primrow does not answer");
  await shows("products of Shopify");
  now = ready();
  await page.clock.runFor(30_000);
  await shows("Primrow operates");
  expect(await page.getByRole("status").textContent()).not.toContain("products of Shopify");
});

it("tells a screen reader only the changes", async () => {
  await open();
  await shows("Primrow operates");
  const changes = await page.getByRole("status").evaluateHandle((one) => {
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push(one.textContent ?? ""));
    observer.observe(one, { childList: true, characterData: true, subtree: true });
    return seen;
  });
  const next = page.waitForResponse("**/status/now");
  await page.clock.runFor(30_000);
  await next;
  now = (route) => route.fulfill({ status: 502 });
  await page.clock.runFor(30_000);
  await shows("Primrow does not answer");
  expect(await changes.jsonValue()).toEqual([expect.stringContaining("does not answer")]);
});

it("does not wait for an answer without an end", async () => {
  await open();
  await shows("Primrow operates");
  now = () => new Promise(() => {});
  await page.clock.runFor(30_000);
  // Caddy can need 18 seconds to tell that the server does not answer.
  await page.clock.runFor(18_000);
  await shows("Primrow operates");
  await page.clock.runFor(2000);
  await shows("This page cannot check Primrow now");
});

it.each([
  ["the search engine", answer("up", "down"), "The search does not operate"],
  ["both parts", answer("down", "down"), "The search does not operate"],
  ["the database", answer("down", "up"), "Merchants cannot save"],
  ["nothing, but the answer is late", answer("up", "up", 1100), "Primrow is slow"],
  ["nothing, and the answer is not late", answer("up", "up", 900), "Primrow operates"],
  ["the proxy of the server", (one: Route) => one.fulfill({ status: 503 }), "does not answer"],
] as const)("tells what stopped: %s", async (_, given, text) => {
  now = given;
  await open();
  await shows(text);
});

it.each([
  ["no connection", (one: Route) => one.abort()],
  ["a different page", (one: Route) => one.fulfill({ status: 200, body: "<p>Sign in</p>" })],
  ["no such address", (one: Route) => one.fulfill({ status: 404, body: "<p>Not here</p>" })],
] as const)("does not report a stop when the check itself fails: %s", async (_, given) => {
  now = given;
  await open();
  await shows("This page cannot check Primrow now");
});

it("tells a merchant what to do when only their shop has a problem", async () => {
  await open();
  const main = page.getByRole("main");
  const email = main.getByRole("link", { name: "hello@umar.codes" });
  expect(await email.getAttribute("href")).toBe("mailto:hello@umar.codes");
  // A person with their own server must not trust this page.
  expect(await main.textContent()).toContain("your own server");
});

it("says that it needs JavaScript when there is none", async () => {
  await start({ javaScriptEnabled: false });
  await open();
  // Not `getByText`, because Playwright does not look for a text inside this element.
  const text = page.locator("noscript p");
  expect([await text.isVisible(), await text.textContent()]).toEqual([
    true,
    expect.stringContaining("needs JavaScript"),
  ]);
  expect(await page.getByRole("status").textContent()).toBe("");
});

it("fits a phone", async () => {
  await start({ viewport: { width: 360, height: 740 }, hasTouch: true });
  now = answer("up", "down");
  await open();
  await shows("The search does not operate");
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(client);
});
