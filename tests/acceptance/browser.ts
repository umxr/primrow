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

/** Builds the pages in a new folder, because a different check can build them at the same time. */
export async function buildPages() {
  const folder = await mkdtemp(join(tmpdir(), "primrow-pages-"));
  const cwd = fileURLToPath(new URL("../../apps/admin", import.meta.url));
  await promisify(execFile)("pnpm", ["exec", "vite", "build", "--outDir", folder], { cwd });
  return { folder, remove: () => rm(folder, { recursive: true }) };
}
