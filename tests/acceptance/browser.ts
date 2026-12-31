import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  type Request,
  webkit,
} from "playwright-core";
import { onTestFailed } from "vitest";
import type { PrimrowServer } from "./primrow-server.ts";

/** Safari has the engine WebKit, as each browser on an iPhone. See CONTRIBUTING.md. */
export const isSafari = process.env.TEST_BROWSER === "webkit";

/** Uses the Chrome of this computer, so that the tests download no browser. */
export async function startBrowser(): Promise<Browser> {
  const path = process.env.CHROME_PATH;
  const browser = isSafari
    ? await webkit.launch()
    : await chromium.launch(path ? { executablePath: path } : { channel: "chrome" });
  // The scripts that make the pictures also use this browser.
  if (!process.env.VITEST) return browser;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    explainFailure(context);
    return context;
  };
  return browser;
}

/**
 * Writes the requests and the text of the pages after a test that failed. A wait that ends tells only
 * what did not come, and not if a request got no answer or an error.
 */
function explainFailure(context: BrowserContext) {
  const start = performance.now();
  const lines: string[] = [];
  const waiting = new Set<Request>();
  const note = (text: string) => lines.push(`${Math.round(performance.now() - start)} ms ${text}`);
  // A query can have a token, and the log of CI is public.
  const withoutQuery = (url: string) => url.replace(/[?#].*/s, "");
  const nameOf = (request: Request) => `${request.method()} ${withoutQuery(request.url())}`;
  context.on("request", (request) => {
    waiting.add(request);
    note(`asks ${nameOf(request)}`);
  });
  // The body can stop after the status, so the answer is complete only at `requestfinished`.
  context.on("response", (response) =>
    note(`gets ${response.status()} ${nameOf(response.request())}`),
  );
  context.on("requestfinished", (request) => waiting.delete(request));
  context.on("requestfailed", (request) => {
    waiting.delete(request);
    note(`fails ${nameOf(request)} ${request.failure()?.errorText}`);
  });
  const noteWaiting = () => {
    for (const request of waiting) note(`has no complete answer to ${nameOf(request)}`);
    waiting.clear();
  };
  const close = context.close.bind(context);
  context.close = async (options) => {
    // The report of the failure comes after this, and the page is gone then. A closed page also ends
    // its requests.
    noteWaiting();
    for (const page of context.pages()) {
      const text = await page.locator("body").innerText({ timeout: 1000 }).catch(String);
      note(`shows ${withoutQuery(page.url())}\n${text.slice(0, 2000)}`);
    }
    await close(options);
  };
  onTestFailed(({ task }) => {
    noteWaiting(); // A failed test can leave a context open.
    const report = `The last requests and pages of "${task.name}" in ${task.file.name}:\n${lines.slice(-60).join("\n")}\n`;
    console.error(report);
    // `check.sh` shows only the end of the output, so CI shows this file.
    const folder = process.env.RUNNER_TEMP;
    if (folder) appendFileSync(join(folder, "browser-failures.log"), report);
  });
}

/** Builds the pages in a new folder. */
export async function buildPages() {
  const folder = await mkdtemp(join(tmpdir(), "primrow-pages-"));
  const cwd = fileURLToPath(new URL("../../apps/admin", import.meta.url));
  // Vite permits only one build of a project at a time, and `check.sh` also builds the pages.
  const options = ["build", "--bypass-lock", "--outDir", folder];
  // Vitest sets NODE_ENV to "test", and React then does each effect two times, as in development.
  const env = { ...process.env, NODE_ENV: "production" };
  await promisify(execFile)(join(cwd, "node_modules/.bin/vite"), options, { cwd, env });
  return { folder, remove: () => rm(folder, { recursive: true }) };
}

/**
 * Opens the app in a false Shopify admin. `askPermission` is the dialog that asks the merchant for
 * more access. It gives true when the merchant agrees.
 */
export async function openInShopify(
  page: Page,
  server: PrimrowServer,
  shop: string,
  user = "1",
  askPermission: (scopes: string[]) => boolean = () => false,
) {
  await page.exposeFunction("newIdToken", () => server.idToken(shop, user));
  await page.exposeFunction("askPermission", (scopes: string[]) => ({
    result: askPermission(scopes) ? "granted-all" : "declined-all",
  }));
  await page.route("https://cdn.shopify.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.shopify = {
        idToken: () => window.newIdToken(),
        scopes: { request: (scopes) => window.askPermission(scopes) },
      };`,
    }),
  );
  await page.goto(`${server.url}/?id_token=${server.idToken(shop, user)}`);
}

/**
 * React shows an answer of the server after a message to itself, and a busy computer delivers that
 * message late. Run this before the page opens. The function that it gives starts the delay.
 */
export async function prepareBusy(page: Page) {
  await page.addInitScript(() => {
    const send = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...message: [unknown]) {
      if (document.title.endsWith("busy")) window.setTimeout(() => send.apply(this, message), 1500);
      else send.apply(this, message);
    };
  });
  return () =>
    page.evaluate(() => {
      document.title += " busy";
    });
}

/**
 * Safari does not give the focus to a button that a person clicks, and the element that had it loses
 * it. This can also be the button itself. Run this before the page opens.
 */
export const clickAsSafari = (page: Page) =>
  page.addInitScript(() => {
    // The browser acts after all functions of the page, when none of them prevents it.
    addEventListener("mousedown", (event) => {
      if (event.defaultPrevented || !(event.target as Element).closest("button")) return;
      event.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
    });
  });
