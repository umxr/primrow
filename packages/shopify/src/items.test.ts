import { expect, it } from "vitest";
import { toCollection, toProduct } from "./items.ts";
import type { Plan } from "./plan.ts";

const metafieldTypes: Record<string, string> = {
  text: "multi_line_text_field",
  texts: "list.single_line_text_field",
  decimal: "number_decimal",
  numbers: "list.number_integer",
  rating: "rating",
  ratings: "list.rating",
  no: "boolean",
  broken: "list.number_integer",
};
const plan: Plan = {
  locale: "en",
  translations: ["de"],
  publicationId: "online",
  markets: [
    { id: "uk", country: "GB", currency: "GBP", countries: ["GB"], isFallback: false },
    { id: "eu", country: "FR", currency: "EUR", countries: ["FR"], isFallback: false },
  ],
  priceLists: [],
  metafields: Object.entries(metafieldTypes).map(([key, type]) => ({
    namespace: "custom",
    key,
    type,
  })),
};

const german = (key: string, value: string | null) => ({ locale0: [{ key, value }] });
const metafields = [
  { value: "Wool", ...german("value", "Wolle") },
  { value: '["a","b"]', ...german("value", '["c"]') },
  { value: "10.4" },
  { value: '["10", "20"]' },
  { value: '{"value": "3.5", "scale_min": "1.0", "scale_max": "5.0"}' },
  { value: '[{"value": "4", "scale_min": "1.0", "scale_max": "5.0"}]' },
  { value: "false" },
  { value: "not a list" },
];
const money = (amount: string, currencyCode: string) => ({ amount, currencyCode });

const root = {
  id: "p",
  handle: "shirt",
  title: "Shirt",
  descriptionHtml: "",
  vendor: "",
  productType: "Tops",
  tags: ["new"],
  status: "ACTIVE",
  hasOnlyDefaultVariant: false,
  isInOnlineStore: true,
  market0: true,
  market1: false,
  locale0: [
    { key: "title", value: "Hemd" },
    { key: "product_type", value: "Oberteile" },
    // An empty translation must not hide the original text.
    { key: "handle", value: "" },
  ],
  options: [
    {
      name: "Color",
      ...german("name", "Farbe"),
      optionValues: [{ name: "Red", ...german("name", "Rot") }],
    },
  ],
  ...Object.fromEntries(metafields.map((metafield, i) => [`metafield${i}`, metafield])),
};
const variant = {
  id: "v",
  __parentId: "p",
  sku: "",
  availableForSale: true,
  selectedOptions: [{ name: "Color", value: "Red" }],
  market0: { price: money("10.0", "GBP"), compareAtPrice: money("9.0", "GBP") },
  market1: { price: money("12.0", "EUR"), compareAtPrice: money("15.0", "EUR") },
};
const children = [
  { id: "i1", __parentId: "p", alt: "Front", image: { url: "/1.jpg" }, ...german("alt", "Vorn") },
  { id: "i2", __parentId: "p", alt: "", image: { url: "/2.jpg" }, ...german("alt", null) },
  { id: "i3", __parentId: "p", alt: "Not ready", image: null, locale0: [] },
  variant,
  // Shopify can give an item two times when it changes during the operation.
  { ...variant, availableForSale: false },
];

it("gives a product with each type of metafield, and without empty texts", () => {
  expect(toProduct({ root, children }, plan)).toEqual({
    id: "p",
    handle: { en: "shirt" },
    title: { en: "Shirt", de: "Hemd" },
    description: { en: "" },
    productType: { en: "Tops", de: "Oberteile" },
    tags: ["new"],
    images: [{ url: "/1.jpg", alt: { en: "Front", de: "Vorn" } }, { url: "/2.jpg" }],
    publishedIn: ["uk"],
    variants: [
      {
        id: "v",
        available: false,
        options: [{ name: { en: "Color", de: "Farbe" }, value: { en: "Red", de: "Rot" } }],
        prices: {
          // A "compare at" amount below the price is not a reduction.
          uk: { amount: "10.0", currency: "GBP" },
          eu: { amount: "12.0", currency: "EUR", compareAt: "15.0" },
        },
      },
    ],
    metafields: {
      "custom.text": { type: "localizedText", value: { en: "Wool", de: "Wolle" } },
      "custom.texts": { type: "localizedText", value: { en: ["a", "b"], de: ["c"] } },
      "custom.decimal": { type: "number", value: 10.4 },
      "custom.numbers": { type: "number", value: [10, 20] },
      "custom.rating": { type: "number", value: 3.5 },
      "custom.ratings": { type: "number", value: [4] },
      "custom.no": { type: "boolean", value: false },
    },
  });
});

it("keeps the order of a collection, and each product one time", () => {
  const collection = { id: "c", handle: "all", title: "All", isInOnlineStore: true, locale0: [] };
  const products = ["b", "a", "b"].map((id) => ({ id, __parentId: "c" }));
  expect(toCollection({ root: collection, children: products }, plan)).toEqual({
    id: "c",
    handle: { en: "all" },
    title: { en: "All" },
    productIds: ["b", "a"],
  });
});
