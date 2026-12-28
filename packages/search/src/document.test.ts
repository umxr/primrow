import type { Product, Variant } from "@primrow/core";
import { expect, it } from "vitest";
import { MAX_CHOICES, toDocument } from "./document.ts";

const variant = (id: string, changes: Partial<Variant> = {}): Variant => ({
  id,
  available: false,
  options: [],
  prices: {},
  ...changes,
});

const product = (changes: Partial<Product>): Product => ({
  id: "1",
  title: { en: "Jacket" },
  description: { en: "" },
  tags: [],
  images: [],
  publishedIn: [],
  variants: [],
  metafields: {},
  ...changes,
});

const wordsIn = (texts: string[] | undefined) => texts?.join(" ").split(/\s+/).filter(Boolean);

it("keeps the words of each language apart, and the exact values in the default language", () => {
  const colour = { en: "Colour", de: "Farbe" };
  const document = toDocument(
    product({
      handle: { en: "jacket", de: "jacke" },
      title: { en: "Jacket", de: "Jacke" },
      images: [{ url: "/1.jpg", alt: { en: "Front", de: "Vorne" } }, { url: "/2.jpg" }],
      description: { en: "<p>Warm<br>and <b>dry</b></p>", de: "a < b" },
      vendor: "Example",
      productType: { en: "Coats", de: "Mäntel" },
      tags: ["winter"],
      publishedIn: ["eu"],
      variants: [
        variant("1", {
          sku: "J-1",
          options: [{ name: colour, value: { en: "Blue", de: "Blau" } }],
          prices: {
            eu: { amount: "10.00", currency: "EUR", compareAt: "30.00" },
            uk: { amount: "8.00", currency: "GBP" },
          },
        }),
        variant("2", {
          available: true,
          options: [{ name: colour, value: { en: "Red" } }],
          prices: { eu: { amount: "9.00", currency: "EUR", compareAt: "20.00" } },
        }),
      ],
      metafields: {
        care: { type: "localizedText", value: { en: ["cold", "dry"], de: ["kalt"] } },
        code: { type: "string", value: "X1" },
        warm: { type: "boolean", value: true },
        sizes: { type: "number", value: [1.5, 2] },
      },
    }),
    "en",
  );
  expect(wordsIn(document.text.description.default)).toEqual([
    ...["Warm", "and", "dry"],
    ...["cold", "dry", "X1"],
  ]);
  expect(document).toMatchObject({
    types: { default: ["coat", "de:coat", "coats"], de: ["mantel", "de:mantel"] },
    text: {
      title: { default: ["Jacket"], de: ["Jacke"] },
      attributes: {
        default: ["Example", "winter", "Coats", "Colour", "Blue", "Red"],
        de: ["Mäntel", "Farbe", "Blau"],
      },
      skus: { default: ["J-1", "J1"] },
      description: { de: ["a < b", "kalt"] },
    },
    publishedIn: ["eu"],
    available: true,
    vendor: "Example",
    productType: "Coats",
    tags: ["winter"],
    metafields: { care: ["cold", "dry"], code: ["X1"], warm: ["true"] },
    numbers: { sizes: [1.5, 2] },
    every: {
      options: ["Colour=Blue", "Colour=Red"],
      prices: { eu: [10, 9], uk: [8] },
      lowest: { eu: 9, uk: 8 },
      // The second variant has no price in "uk".
      highest: { eu: 10 },
    },
    buyable: {
      options: ["Colour=Red"],
      prices: { eu: [9] },
      lowest: { eu: 9 },
      highest: { eu: 9 },
    },
    choices: [
      {
        option: "Colour=Blue",
        every: { options: ["Colour=Blue"], prices: { eu: [10], uk: [8] } },
        buyable: { options: [], prices: {} },
      },
      {
        option: "Colour=Red",
        every: { options: ["Colour=Red"], prices: { eu: [9] } },
        buyable: { options: ["Colour=Red"], prices: { eu: [9] } },
      },
    ],
    manyChoices: false,
    labels: {
      // "care" has two values and one German text, so nothing tells which value it is.
      de: [
        '["type","Coats","Mäntel"]',
        '["option","Colour","Farbe"]',
        '["option.Colour","Blue","Blau"]',
      ],
    },
    prices: [
      {
        market: "eu",
        range: { min: "9.00", max: "10.00", currency: "EUR", compareAt: "20.00" },
      },
      {
        market: "uk",
        range: { min: "8.00", max: "8.00", currency: "GBP" },
      },
    ],
    variants: [
      { options: ["Colour=Blue"], available: false, prices: { eu: 10, uk: 8 } },
      { options: ["Colour=Red"], available: true, prices: { eu: 9 } },
    ],
    card: {
      title: { default: "Jacket", de: "Jacke" },
      handle: { default: "jacket", de: "jacke" },
      image: { url: "/1.jpg", alt: { default: "Front", de: "Vorne" } },
    },
  });
});

it.each([
  ["<p>Caf&eacute;&nbsp;or&#32;bar</p>", ["Café", "or", "bar"]],
  ["Fish &amp; chips &#8211; &#x1F41F;", ["Fish", "&", "chips", "–", "🐟"]],
  // The first text is about a tag, and the second one is about an entity.
  ["Use &lt;b&gt;bold&lt;/b&gt;<br>here", ["Use", "<b>bold</b>", "here"]],
  ["Write &amp;lt;", ["Write", "&lt;"]],
  ["Snow&shy;board", ["Snowboard"]],
  // A browser also shows these as they are.
  ["R&D &unknown; &#; & co", ["R&D", "&unknown;", "&#;", "&", "co"]],
  ["&#0;&#xD800;&#x110000;x", ["\ufffd\ufffd\ufffdx"]],
])("gives the text that a shopper sees for %s", (html, expected) => {
  const { text } = toDocument(product({ description: { en: html } }), "en");
  expect(wordsIn(text.description.default)).toEqual(expected);
});

it("does not mix a name and its value", () => {
  const { every } = toDocument(
    product({
      variants: [
        variant("1", {
          options: [
            { name: { en: "a=b" }, value: { en: "c" } },
            { name: { en: "a" }, value: { en: "b=c" } },
          ],
        }),
      ],
    }),
    "en",
  );
  expect(new Set(every.options).size).toBe(2);
});

it("accepts each name of a locale, but gives no field to a name with special characters", () => {
  const { text, card } = toDocument(
    product({ title: { en: "Jacket", constructor: "Jacke", "*": "Veste", "a.b": "Giacca" } }),
    "en",
  );
  expect(text.title).toEqual({ default: ["Jacket"], constructor: ["Jacke"] });
  expect(card).toEqual({ title: { default: "Jacket", constructor: "Jacke" } });
});

it("stores no choices when they are too many for one document", () => {
  const markets = Array.from({ length: 50 }, (_, index) => `market ${index}`);
  /** Each variant has a new value for one option, and one of these prices. */
  const choicesOf = (values: number, prices: number) => {
    const variants = Array.from({ length: 1000 }, (_, index) =>
      variant(`${index}`, {
        options: [{ name: { en: "Size" }, value: { en: `${index % values}` } }],
        prices: Object.fromEntries(
          markets.map((market) => [market, { amount: `${index % prices}`, currency: "EUR" }]),
        ),
      }),
    );
    const { choices, manyChoices } = toDocument(product({ variants }), "en");
    expect(manyChoices).toBe(choices.length === 0);
    return choices.length;
  };
  expect(choicesOf(10, 7)).toBe(10);
  expect(choicesOf(MAX_CHOICES + 1, 1), "many values").toBe(0);
  expect(choicesOf(10, 1000), "each value has 100 prices in each market").toBe(0);

  const withNames = (letters: number) => {
    const variants = Array.from({ length: 2048 }, (_, index) =>
      variant(`${index}`, {
        options: [1, 13, 166].map((step) => ({
          name: { en: `${step} `.padEnd(letters, "x") },
          value: { en: `${Math.floor(index / step) % 166} `.padEnd(letters, "x") },
        })),
      }),
    );
    return toDocument(product({ variants }), "en").choices.length;
  };
  expect(withNames(8)).toBeGreaterThan(300);
  expect(withNames(200), "long names and values").toBe(0);
});

it("limits the texts in other languages of one product", () => {
  const locales = Array.from({ length: 20 }, (_, index) => `l${index}`);
  const texts = (text: string) => ({
    en: text,
    ...Object.fromEntries(locales.map((locale) => [locale, `${text} ${locale}`])),
  });
  const variants = Array.from({ length: 2048 }, (_, index) =>
    variant(`${index}`, {
      options: ["Size", "Color", "Length"].map((name) => ({
        name: texts(name),
        value: texts(`${"x".repeat(40)} ${index}`),
      })),
    }),
  );
  const long = { type: "localizedText", value: texts("x".repeat(60_000)) } as const;
  const { labels } = toDocument(product({ variants, metafields: { long } }), "en");
  expect(JSON.stringify(labels).length).toBeLessThan(700_000);
  expect(labels.l19?.slice(0, 4)).toEqual([
    ...["Size", "Color", "Length"].map((name) => `["option","${name}","${name} l19"]`),
    `["option.Size","${"x".repeat(40)} 0","${"x".repeat(40)} 0 l19"]`,
  ]);
  expect(JSON.stringify(labels)).not.toContain("metafield");
});

it("keeps the texts in their own language after a change of the store language", () => {
  const boots = product({ title: { en: "Boots", de: "Stiefel" } });
  const { text, card } = toDocument(boots, "en", [], "de");
  // A German index has no rules for English words in the field "default".
  expect(text.title).toEqual({ default: ["Boots"], en: ["Boots"], de: ["Stiefel"] });
  expect(card.title).toEqual({ default: "Boots", en: "Boots", de: "Stiefel" });
  expect(toDocument(boots, "en").text.title).toEqual({ default: ["Boots"], de: ["Stiefel"] });
});
