import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type Browser, chromium } from "playwright-core";

/** Uses the Chrome of this computer, so that the tests download no browser. */
export const startBrowser = (): Promise<Browser> =>
  chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" },
  );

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
