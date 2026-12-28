// UMA-373: a person reads and searches the documentation on primrow.com/docs. Its source stays plain
// Markdown, so that GitHub shows it too.
import { readdir, readFile } from "node:fs/promises";
import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { startBrowser } from "./browser.ts";
import { startSite } from "./site-server.ts";

const DOCS = new URL("../../docs/", import.meta.url);
const sources = (await readdir(DOCS)).filter((name) => name.endsWith(".md"));
const addressOf = (source: string) =>
  source === "README.md" ? "/docs/" : `/docs/${source.replace(".md", "")}/`;

let site: Awaited<ReturnType<typeof startSite>>;
let browser: Browser;
beforeAll(async () => {
  [site, browser] = await Promise.all([startSite(), startBrowser()]);
}, 120_000);
afterAll(async () => {
  await Promise.all([site?.stop(), browser?.close()]);
});

let page: Page;
let faults: string[];
let origins: Set<string>;
beforeEach(async () => {
  faults = [];
  origins = new Set();
  page = await browser.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => faults.push(error.message));
  page.on("response", (one) => one.status() >= 400 && faults.push(one.url()));
  page.on("request", (one) => origins.add(new URL(one.url()).origin));
});
afterEach(async () => {
  await page.close();
  expect(faults).toEqual([]);
  // No other company learns who reads the documentation.
  expect([...origins].filter((origin) => `${origin}/` !== site.url)).toEqual([]);
});
const open = (address: string) =>
  page.goto(new URL(address, site.url).href, { waitUntil: "networkidle" });

it.each(sources)("shows docs/%s with its title, its menu and its source", async (source) => {
  const address = addressOf(source);
  const [, title = ""] = /^# (.+)$/m.exec(await readFile(new URL(source, DOCS), "utf8")) ?? [];
  expect(title).not.toBe("");
  const files: string[] = [];
  page.on("requestfinished", (one) => files.push(new URL(one.url()).pathname));
  await open(address);
  expect(files.filter((file) => file.endsWith(".woff2")).length).toBeGreaterThan(0);
  expect(await page.getByRole("heading", { level: 1 }).allTextContents()).toEqual([title]);
  expect(await page.title()).toContain(title);
  const menu = page.getByRole("navigation", { name: "Main" });
  for (const other of sources) {
    expect(await menu.locator(`a[href="${addressOf(other)}"]`).count(), other).toBe(1);
  }
  expect(await menu.locator('[aria-current="page"]').getAttribute("href")).toBe(address);
  // Google shows this address.
  expect(await page.locator('link[rel="canonical"]').getAttribute("href")).toBe(
    `https://primrow.com${address}`,
  );
  const change = `https://github.com/umxr/primrow/edit/main/docs/${source}`;
  expect(await page.locator(`a[href="${change}"]`).count()).toBe(1);
});

it("finds a page with the search", async () => {
  await open("/docs/");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("synonym");
  const result = page.getByRole("dialog").getByRole("link", { name: /pin, boost, bury/i });
  await result.first().click();
  await page.waitForURL(/\/docs\/rules\//);
  const entry = await readFile(new URL("pagefind/pagefind-entry.json", site.folder), "utf8");
  expect(JSON.parse(entry).languages.en.page_count).toBe(sources.length);
});

it("has only links that operate", async () => {
  const files = await readdir(site.folder, { recursive: true });
  const pages = new Map<string, string>();
  for (const file of files.filter((name) => name.endsWith(".html"))) {
    const address = `/${file.replace(/index\.html$/, "")}`;
    pages.set(address, await readFile(new URL(file, site.folder), "utf8"));
  }
  const broken: string[] = [];
  let anchors = 0;
  for (const [from, html] of pages) {
    // The page for an unknown address has no address of its own.
    const text = from === "/404.html" ? html.replace(/<link rel="canonical"[^>]*>/, "") : html;
    for (const [, link = ""] of text.matchAll(/ (?:href|src)="([^"]+)"/g)) {
      const { origin, pathname, hash } = new URL(link, new URL(from, "https://primrow.com"));
      if (origin !== "https://primrow.com" || /^\/demo\/?$/.test(pathname)) continue;
      const target = pages.get(pathname) ?? pages.get(`${pathname}/`);
      if (!target && !files.includes(pathname.slice(1))) broken.push(`${from}: ${link}`);
      if (!target || !hash) continue;
      // The links of the menu "On this page" are not from the source.
      if (pathname !== from) anchors++;
      if (!target.includes(` id="${decodeURIComponent(hash.slice(1))}"`)) {
        broken.push(`${from}: ${link}`);
      }
    }
  }
  expect(broken).toEqual([]);
  expect(anchors).toBeGreaterThan(10);
});

it("tells a visitor of an unknown address where to go", async () => {
  const answer = await open("/docs/unknown");
  expect(answer?.status()).toBe(404);
  // Only this fault is correct. The files of the page must load.
  faults = faults.filter((address) => address !== answer?.url());
  await page.getByRole("heading", { level: 1, name: "This page does not exist" }).waitFor();
  await page.getByRole("link", { name: "the start of the documentation" }).click();
  await page.getByRole("heading", { level: 1, name: "Documentation of Primrow" }).waitFor();
});
