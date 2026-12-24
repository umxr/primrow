import type { Product, Variant } from "@primrow/core";
import { expect, it } from "vitest";
import { toDocument } from "./document.ts";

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
    options: ["Colour=Blue", "Colour=Red"],
    metafields: ["care=cold", "care=dry", "code=X1", "warm=true"],
    numbers: [{ key: "sizes", value: [1.5, 2] }],
    prices: [
      {
        market: "eu",
        lowest: 9,
        highest: 10,
        range: { min: "9.00", max: "10.00", currency: "EUR", compareAt: "20.00" },
      },
      {
        market: "uk",
        lowest: 8,
        highest: 8,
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
  const { metafields } = toDocument(
    product({
      metafields: {
        "a=b": { type: "string", value: "c" },
        a: { type: "string", value: "b=c" },
      },
    }),
    "en",
  );
  expect(new Set(metafields).size).toBe(2);
});

it("accepts each name of a locale, but gives no field to a name with special characters", () => {
  const { text, card } = toDocument(
    product({ title: { en: "Jacket", constructor: "Jacke", "*": "Veste", "a.b": "Giacca" } }),
    "en",
  );
  expect(text.title).toEqual({ default: ["Jacket"], constructor: ["Jacke"] });
  expect(card).toEqual({ title: { default: "Jacket", constructor: "Jacke" } });
});
