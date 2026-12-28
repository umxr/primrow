// UMA-366: Primrow has one logo and one pair of fonts, and they are the same in each place.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const ROOT = new URL("../../", import.meta.url);

it("has the logo and the fonts only in assets", async () => {
  const names = ["icon.svg", "logo.svg", "*.woff2"].map((name) => `:(glob)**/${name}`);
  const { stdout } = await promisify(execFile)("git", ["ls-files", "--", ...names], { cwd: ROOT });
  const files = stdout.trim().split("\n");
  expect(files).toContain("assets/icon.svg");
  expect(files.filter((file) => !file.startsWith("assets/"))).toEqual([]);
});

it.each(["icon.svg", "logo.svg"])("draws %s without a font of the computer", async (file) => {
  expect(await readFile(new URL(`assets/${file}`, ROOT), "utf8")).not.toMatch(/<text|font-family/);
});
