// UMA-366: Primrow has one logo and one pair of fonts, and they are the same in each place.
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url));

// GitHub Pages builds the site only from `docs`, so that folder needs its own copies.
it.each(["icon.svg", "logo.svg", "fonts/funnel-display.woff2", "fonts/funnel-sans.woff2"])(
  "has the same %s in the documentation as in assets",
  async (file) => {
    expect((await read(`docs/${file}`)).equals(await read(`assets/${file}`))).toBe(true);
  },
);

it.each(["icon.svg", "logo.svg"])("draws %s without a font of the computer", async (file) => {
  expect((await read(`assets/${file}`)).toString()).not.toMatch(/<text|font-family/);
});
