import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type Browser, chromium, type Page, webkit } from "playwright-core";
import type { PrimrowServer } from "./primrow-server.ts";

/** Safari has the engine WebKit, as each browser on an iPhone. See CONTRIBUTING.md. */
export const isSafari = process.env.TEST_BROWSER === "webkit";

/** Uses the Chrome of this computer, so that the tests download no browser. */
export function startBrowser(): Promise<Browser> {
  if (isSafari) return webkit.launch();
  const path = process.env.CHROME_PATH;
  return chromium.launch(path ? { executablePath: path } : { channel: "chrome" });
}

/** Builds the pages in a new folder. */
export async function buildPages() {
  const folder = await mkdtemp(join(tmpdir(), "primrow-pages-"));
  const cwd = fileURLToPath(new URL("../../apps/admin", import.meta.url));
  // Vite permits only one build of a project at a time, and `check.sh` also builds the pages.
  const command = ["exec", "vite", "build", "--bypass-lock", "--outDir", folder];
  // Vitest sets NODE_ENV to "test", and React then does each effect two times, as in development.
  const env = { ...process.env, NODE_ENV: "production" };
  await promisify(execFile)("pnpm", command, { cwd, env });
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
