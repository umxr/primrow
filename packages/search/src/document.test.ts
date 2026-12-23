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
  const words = (text: string[] | undefined) => text?.join(" ").split(/\s+/).filter(Boolean);
  expect(words(document.text.description.default)).toEqual(["Warm", "and", "dry"]);
  expect(document).toMatchObject({
    text: {
      title: { default: ["Jacket"], de: ["Jacke"] },
      description: { de: ["a < b"] },
      vendor: { default: ["Example"] },
      productType: { default: ["Coats"], de: ["Mäntel"] },
      tags: { default: ["winter"] },
      skus: { default: ["J-1"] },
      options: { default: ["Colour", "Blue", "Red"], de: ["Farbe", "Blau"] },
      metafields: { default: ["cold", "dry", "X1"], de: ["kalt"] },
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
    card: {
      title: { default: "Jacket", de: "Jacke" },
      handle: { default: "jacket", de: "jacke" },
      image: { url: "/1.jpg", alt: { default: "Front", de: "Vorne" } },
    },
  });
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
