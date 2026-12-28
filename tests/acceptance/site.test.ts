// UMA-368: a visitor of the home page understands what Primrow does, and tries it immediately.
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startBrowser } from "./browser.ts";

const SITE = new URL("../../site/", import.meta.url);
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const WAIT = { timeout: 5000 };

let server: Server;
let browser: Browser;
let url: string;
beforeAll(async () => {
  server = createServer(async (request, answer) => {
    const path = new URL(request.url ?? "", "http://x").pathname.slice(1) || "index.html";
    const file = await readFile(new URL(path, SITE)).catch(() => undefined);
    answer.writeHead(file ? 200 : 404, { "content-type": TYPES[extname(path)] ?? "text/plain" });
    answer.end(file);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await startBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.close();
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
  page.on("response", (one) => one.status() >= 400 && faults.push(one.url()));
  await page.goto(url, { waitUntil: "networkidle" });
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
const first = (title: string) => page.getByRole("button", { name: `Put ${title} first` });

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

it("asks no other company for files, and is small", async () => {
  const answers: { origin: string; size: number }[] = [];
  page.on("response", async (one) => {
    const body = await one.body();
    answers.push({ origin: new URL(one.url()).origin, size: body.length });
  });
  await page.reload({ waitUntil: "networkidle" });
  expect(new Set(answers.map(({ origin }) => `${origin}/`))).toEqual(new Set([url]));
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

it("gives a shared link a title, a text and a large picture", async () => {
  const tag = (name: string) =>
    page.locator(`meta[property="${name}"], meta[name="${name}"]`).getAttribute("content");
  expect(await tag("og:title")).toContain("Primrow");
  expect(await tag("og:description")).toContain("search");
  expect(await tag("og:url")).toBe("https://primrow.com/");
  expect(await tag("twitter:card")).toBe("summary_large_image");
  const picture = new URL((await tag("og:image")) ?? "");
  expect(picture.origin).toBe("https://primrow.com");
  const file = await readFile(new URL(picture.pathname.slice(1), SITE));
  // The first part of a PNG has its width and its height.
  expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([1200, 630]);
});
