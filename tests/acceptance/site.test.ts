// UMA-368: a visitor of the home page understands what Primrow does, and tries it immediately.
import { readFile } from "node:fs/promises";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startBrowser } from "./browser.ts";
import { startSite } from "./site-server.ts";

const WAIT = { timeout: 5000 };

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
async function open(options: Parameters<Browser["newContext"]>[0] = {}) {
  await context?.close();
  context = await browser.newContext(options);
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on("pageerror", (error) => faults.push(error.message));
  // The browser writes here when the page breaks its own Content-Security-Policy.
  page.on("console", (one) => one.type() === "error" && faults.push(one.text()));
  page.on("response", (one) => one.status() >= 400 && faults.push(one.url()));
  await page.goto(site.url, { waitUntil: "networkidle" });
}
beforeEach(async () => {
  faults = [];
  await open();
});
afterEach(async () => {
  await context.close();
  expect(faults).toEqual([]);
});

const products = () =>
  page.getByRole("list", { name: "Products" }).getByRole("heading").allTextContents();
const first = (title: string) =>
  page.getByRole("button", { name: `Put first: ${title}`, exact: true });

it("tells what Primrow is, and leads to the demo, the documentation and the code", async () => {
  const title = page.getByRole("heading", { level: 1 });
  expect(await title.textContent()).toBe("You decide the first row");
  expect(await page.getByRole("main").textContent()).toContain("Open source search");
  // A person who installs it must know this before.
  expect(await page.getByRole("main").textContent()).toContain("no releases yet");
  const addresses = await page
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  for (const address of ["/demo", "/docs", "https://github.com/umxr/primrow"]) {
    expect(addresses).toContain(address);
  }
});

it.each(["no-preference", "reduce"] as const)(
  "puts the product of the visitor first, with the motion setting %s",
  async (reducedMotion) => {
    await open({ reducedMotion });
    const before = await products();
    expect(before.length).toBeGreaterThan(4);
    const last = before.at(-1) ?? "";
    await first(last).click();
    await vi.waitFor(async () => {
      expect(await products()).toEqual([last, ...before.slice(0, -1)]);
    }, WAIT);
    // Two fast clicks must not lose a product.
    await first(before[1] ?? "").click();
    await first(before[2] ?? "").click();
    await vi.waitFor(async () => {
      expect((await products()).slice(0, 3)).toEqual([before[2], before[1], last]);
    }, WAIT);
    expect((await products()).toSorted()).toEqual(before.toSorted());
  },
);

it("operates by keyboard, and tells the change to a screen reader", async () => {
  const [, second = ""] = await products();
  await first(second).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("status").filter({ hasText: second }).waitFor();
  expect((await products())[0]).toBe(second);
  const focused = await page.evaluate(() => document.activeElement?.closest("li")?.textContent);
  expect(focused).toContain(second);
});

/** Clicks two times in the same place, as a person who expects a double click. */
async function clickTwice(title: string, delay: number) {
  await first(title).scrollIntoViewIfNeeded();
  const { x, y, width, height } = (await first(title).boundingBox()) ?? expect.fail("no button");
  for (let clicks = 1; clicks <= 2; clicks++) {
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down({ clickCount: clicks });
    await page.mouse.up({ clickCount: clicks });
    if (clicks === 1) await page.waitForTimeout(delay);
  }
}

it.each([
  ["no-preference", 60],
  ["no-preference", 250],
  ["no-preference", 400],
  ["reduce", 60],
  ["reduce", 400],
] as const)("takes a double click as one, with the motion %s and %i ms", async (motion, delay) => {
  await open({ reducedMotion: motion });
  const before = await products();
  const title = before[3] ?? "";
  await clickTwice(title, delay);
  expect(await products()).toEqual([title, ...before.filter((one) => one !== title)]);
  const focused = await page.evaluate(() => document.activeElement?.closest("li")?.textContent);
  expect(focused).toContain(title);
});

it("moves each product from the place where the visitor sees it, also during a movement", async () => {
  const [, , , , fifth = "", sixth = ""] = await products();
  const tops = () =>
    page
      .getByRole("list", { name: "Products" })
      .getByRole("listitem")
      .evaluateAll((items) => items.map((one) => one.getBoundingClientRect().y));
  const { seen, next } = await page.evaluate(
    async ([one, two]) => {
      const items = [...document.querySelectorAll(".row li")];
      const read = () =>
        items.map((item) => item.getBoundingClientRect()).map(({ x, y }) => [x, y]);
      const choose = (title?: string) =>
        items
          .find((item) => item.querySelector("h2")?.textContent === title)
          ?.querySelector("button")
          ?.click();
      choose(one);
      // The movement stops in its middle, because in Safari it continues between two reads.
      for (const movement of document.getAnimations()) {
        movement.pause();
        movement.currentTime = 250;
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const seen = read();
      choose(two);
      return { seen, next: read() };
    },
    [sixth, fifth],
  );
  // One product is above the others, so the movement did not end.
  expect(new Set(seen.map(([, y]) => y)).size).toBe(2);
  const after = next.flat();
  const jumps = seen.flat().map((place, index) => Math.abs(place - (after[index] ?? 0)));
  expect(Math.max(...jumps)).toBeLessThan(2);
  await vi.waitFor(async () => expect((await products())[0]).toBe(fifth), WAIT);
  // The row is then calm: no band and no movement stays.
  await vi.waitFor(async () => {
    expect(new Set(await tops()).size).toBe(1);
    expect(await page.locator(".jump").count()).toBe(0);
  }, WAIT);
});

it("does not move anything for a visitor who wants less motion", async () => {
  await open({ reducedMotion: "reduce" });
  const [, second = ""] = await products();
  await first(second).click();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  expect(await page.locator(".jump").count()).toBe(0);
});

it("gives each button the name of what it does after a change", async () => {
  const [old = "", second = ""] = await products();
  await first(second).click();
  await page.getByRole("button", { name: `Is first: ${second}`, exact: true }).waitFor();
  await first(old).waitFor();
});

it("shows the start of the row again after a choice at its end, on a phone", async () => {
  await open({ viewport: { width: 360, height: 740 }, hasTouch: true });
  const last = (await products()).at(-1) ?? "";
  await first(last).tap();
  await vi.waitFor(
    async () => expect(await page.locator(".row").evaluate((row) => row.scrollLeft)).toBe(0),
    WAIT,
  );
});

it("lets the visitor select the text above the row", async () => {
  const hint = page.getByText("Put a different product first.");
  const isOnTop = await hint.evaluate((one) => {
    const { x, y, width, height } = one.getBoundingClientRect();
    return document.elementFromPoint(x + width / 2, y + height / 2) === one;
  });
  expect(isOnTop).toBe(true);
});

it("gives no instruction that needs JavaScript when there is none", async () => {
  await open({ javaScriptEnabled: false });
  expect(await page.getByText("Put a different product first.").isVisible()).toBe(false);
  expect(await page.getByRole("button").count()).toBe(0);
});

it("asks no other company for files, and is small", async () => {
  const answers: { origin: string; size: number }[] = [];
  page.on("response", async (one) => {
    const body = await one.body();
    answers.push({ origin: new URL(one.url()).origin, size: body.length });
  });
  await page.reload({ waitUntil: "networkidle" });
  expect(new Set(answers.map(({ origin }) => `${origin}/`))).toEqual(new Set([site.url]));
  expect(answers.reduce((sum, { size }) => sum + size, 0)).toBeLessThan(100_000);
});

it("fits a phone", async () => {
  await open({ viewport: { width: 360, height: 740 }, hasTouch: true });
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(client);
});

// UMA-374: a merchant without a server asks for access from a phone.
it("lets a merchant ask for access on a phone, after they know what comes next", async () => {
  await open({ viewport: { width: 360, height: 740 }, hasTouch: true });
  // The visitor does not have to look for it below the full page.
  const menu = page.getByRole("navigation");
  const tops = await menu
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().top));
  expect(new Set(tops).size, "lines of the menu").toBe(1);
  await menu.getByRole("link", { name: "Ask for access" }).tap();
  const part = page.getByRole("region", { name: "Ask for access" });
  await vi.waitFor(async () => {
    const top = await part.evaluate((one) => one.getBoundingClientRect().top);
    expect(Math.abs(top)).toBeLessThan(2);
  }, WAIT);
  for (const title of ["What you get", "What it costs", "What happens next"]) {
    expect(await part.getByRole("heading", { name: title }).isVisible()).toBe(true);
  }
  const cost = part.getByRole("listitem").filter({ hasText: "What it costs" });
  expect(await cost.textContent()).toContain("From 39 US dollars each month");
  expect(await cost.textContent()).toContain("a free trial of 21 days");
  expect(await part.textContent()).toContain("in early development");
  const email = part.getByRole("link", { name: "Write an email" });
  const address = new URL((await email.getAttribute("href")) ?? "");
  expect(address.protocol + address.pathname).toBe("mailto:hello@umar.codes");
  // An email program shows a "+" as it is, so a space must be "%20".
  expect(address.search).not.toContain("+");
  expect(address.searchParams.get("subject")).toBe("Access to Primrow");
  expect(address.searchParams.get("body")?.split("\r\n\r\n")).toEqual([
    "Address of my shop:",
    "Number of products:",
    "What I want to change in my search or my collections:",
  ]);
  const color = (one: Element) => getComputedStyle(one).backgroundColor;
  expect(await email.evaluate(color)).not.toBe(await part.evaluate(color));
  expect(await email.evaluate(color)).not.toBe("rgb(255, 255, 255)");
  const ink = await email.evaluate((one) => getComputedStyle(one).color);
  expect(ink).not.toBe(await email.evaluate(color));
  // A visitor without an email program on this device can copy the address.
  expect(await part.getByText("hello@umar.codes").isVisible()).toBe(true);
});

// UMA-379: a merchant and a shopper can read what Primrow does with data, and who pays for a failure.
it.each([
  [
    "Privacy",
    ["90 days", "25 months", "60 days", "random number", "hello@umar.codes", "London"],
    ["Shoppers", "People who use the app", "Your rights"],
  ],
  [
    "Terms",
    ["21 days", "30 days", "England and Wales", "in the 12 months before", "48 hours"],
    ["What we are liable for", "How it ends", "Data about your shoppers and your staff"],
  ],
] as const)("leads from the home page to: %s", async (title, facts, parts) => {
  await open({ viewport: { width: 360, height: 740 }, hasTouch: true });
  await page.getByRole("contentinfo").getByRole("link", { name: title, exact: true }).tap();
  await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
  expect(await page.title()).toContain(title);
  const main = page.getByRole("main");
  const text = (await main.textContent())?.replace(/\s+/g, " ");
  for (const fact of facts) expect(text).toContain(fact);
  for (const part of parts) {
    expect(await main.getByRole("heading", { name: part, exact: true }).isVisible()).toBe(true);
  }
  // A text with a gap for a lawyer or an owner must not go to the public.
  expect(text).not.toMatch(/\[|\bTODO\b/);
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(client);
  // The menu operates from here too.
  await page.getByRole("navigation").getByRole("link", { name: "Ask for access" }).tap();
  await page.getByRole("region", { name: "Ask for access" }).waitFor();
});

it("gives a shared link a title, a text and a large picture", async () => {
  const tag = (name: string) =>
    page.locator(`meta[property="${name}"], meta[name="${name}"]`).getAttribute("content");
  expect(await tag("og:title")).toContain("Primrow");
  expect(await tag("og:description")).toContain("search");
  expect(await tag("og:url")).toBe("https://primrow.com/");
  expect(await tag("twitter:card")).toBe("summary_large_image");
  const picture = new URL((await tag("og:image")) ?? "");
  expect(picture.origin).toBe("https://primrow.com");
  const file = await readFile(new URL(picture.pathname.slice(1), site.folder));
  // The first part of a PNG has its width and its height.
  expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([1200, 630]);
});
