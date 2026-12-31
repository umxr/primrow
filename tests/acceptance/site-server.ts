import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Builds the home page and the documentation, and supplies them. Astro permits only one build of a
 * project at a time, and `check.sh` also builds it. So this builds a copy.
 */
export async function startSite() {
  const copy = await mkdtemp(join(ROOT, "node_modules/.primrow-site-"));
  const isSource = (path: string) => !/\/(node_modules|dist|\.astro)$/.test(path);
  await Promise.all(
    ["assets", "docs", "apps/site", "tsconfig.base.json"].map((path) =>
      cp(join(ROOT, path), join(copy, path), { recursive: true, filter: isSource }),
    ),
  );
  const cwd = join(copy, "apps/site");
  await symlink(join(ROOT, "apps/site/node_modules"), join(cwd, "node_modules"));
  // Not all variables, because Vitest sets DEV, and the search is then not in the pages.
  const { PATH, HOME } = process.env;
  const env = { PATH, HOME, NODE_ENV: "production", ASTRO_TELEMETRY_DISABLED: "1" };
  try {
    await promisify(execFile)(join(cwd, "node_modules/.bin/astro"), ["build"], { cwd, env });
  } catch (error) {
    await rm(copy, { recursive: true });
    throw error;
  }

  // The real rules, because a browser refuses a script inside the HTML of these pages.
  const caddyfile = await readFile(join(ROOT, "infra/demo/Caddyfile"), "utf8");
  const [, rules] = /header @home Content-Security-Policy "([^"]+)"/.exec(caddyfile) ?? [];
  if (!rules) throw new Error("The Caddyfile has no Content-Security-Policy for the home page");

  const folder = pathToFileURL(`${cwd}/dist/`);
  const server = createServer(async (request, answer) => {
    const { pathname } = new URL(request.url ?? "", "http://x");
    const name = pathname.slice(1) + (pathname.endsWith("/") ? "index.html" : "");
    const file = await readFile(new URL(name, folder)).catch(() => undefined);
    const type = file ? (TYPES[extname(name)] ?? "application/octet-stream") : TYPES[".html"];
    if (["/", "/status/"].includes(pathname)) answer.setHeader("content-security-policy", rules);
    answer.writeHead(file ? 200 : 404, { "content-type": type });
    answer.end(file ?? (await readFile(new URL("404.html", folder))));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    folder,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    async stop() {
      server.closeAllConnections();
      server.close();
      await rm(copy, { recursive: true });
    },
  };
}
