// UMA-366: Primrow has one logo and one pair of fonts, and they are the same in each place.
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url));

const FONTS = ["fonts/funnel-display.woff2", "fonts/funnel-sans.woff2", "fonts/OFL.txt"];

// GitHub Pages builds the documentation only from `docs`, and `site` is the full home page. So each
// folder needs its own copies.
it.each([
  ...["icon.svg", "logo.svg", ...FONTS].map((file) => ["docs", file]),
  ...["icon.svg", ...FONTS].map((file) => ["site", file]),
])("has in %s the same %s as in assets", async (folder, file) => {
  expect((await read(`${folder}/${file}`)).equals(await read(`assets/${file}`))).toBe(true);
});

it.each(["icon.svg", "logo.svg"])("draws %s without a font of the computer", async (file) => {
  expect((await read(`assets/${file}`)).toString()).not.toMatch(/<text|font-family/);
});
