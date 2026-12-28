// Speed is the reason that merchants change to Primrow, so the script on the page of a shopper is small.
import { readdir, readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";

const ASSETS = new URL("../../extensions/storefront/assets/", import.meta.url);

it("sends less than 20 KB of compressed script to a shopper", async () => {
  const scripts = (await readdir(ASSETS)).filter((name) => name.endsWith(".js"));
  expect(scripts.length).toBeGreaterThan(0);
  const sizes = await Promise.all(
    scripts.map(async (name) => gzipSync(await readFile(new URL(name, ASSETS))).length),
  );
  expect(sizes.reduce((sum, size) => sum + size)).toBeLessThan(20_000);
});
