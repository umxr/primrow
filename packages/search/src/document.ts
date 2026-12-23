import type { Locale, Localized, LocalizedText, Price, Product, ProductState } from "@primrow/core";
import { decodeHTML } from "entities";
import type { PriceRange } from "./engine.ts";

/**
 * Increase it with each change of the document or of its mapping. The servers then make a new index
 * for each store.
 */
export const DOCUMENT_VERSION = 4;

export const TEXT_FIELDS = [
  "title",
  "description",
  "vendor",
  "productType",
  "tags",
  "skus",
  "options",
  "metafields",
] as const;

/** The key is "default" for the default locale of the store, and else the locale. */
export type ByLocale<T> = Record<string, T>;
type Texts = ByLocale<string[]>;

export interface ProductDocument {
  /** Gives products with the same price one fixed order, so that no product is on two pages. */
  id: string;
  /** For the words of a shopper. */
  text: Record<(typeof TEXT_FIELDS)[number], Texts>;

  // The other fields are for filters and sort orders. A text has its value in the default locale,
  // because each product has that value, and a filter must find the same products in each language.
  /** The IDs of the markets. */
  publishedIn: string[];
  /** True when a shopper can buy one or more variants. */
  available: boolean;
  vendor?: string;
  productType?: string;
  tags: string[];
  /** See `pair`. A merchant can have hundreds of metafields, and each index has a limit for fields. */
  options: string[];
  metafields: string[];
  numbers: { key: string; value: number | number[] }[];
  /** The numbers are for a sort order, and the range has the exact amounts for the shopper. */
  prices: { market: string; lowest: number; highest: number; range: PriceRange }[];
  collections: ProductState["collections"];

  /** Only for the answer of a search. The engine cannot search in it. */
  card: {
    title: ByLocale<string>;
    handle?: ByLocale<string>;
    image?: { url: string; alt?: ByLocale<string> };
  };
}

/** One value for a name and its value. The name has no "=", so that two pairs are never equal. */
const pair = (name: string, value: unknown) => `${encodeURIComponent(name)}=${value}`;

/** The locale of a request becomes a part of a field name, where "*" means all locales. */
export const isFieldName = (locale: Locale) => /^[\w-]+$/.test(locale);

/**
 * An opening "<" of a tag has no space after it, and "a < b" is not a tag. The entities come last,
 * because "&lt;b&gt;" is a text about a tag.
 */
const toText = (html: string) => decodeHTML(html.replace(/<[a-z/!][^<>]*>/gi, " "));

const unique = <T>(values: T[]) => [...new Set(values)];

/** The list has the prices of one market, and it is not empty. */
function toRange(prices: Price[]): PriceRange {
  // When two variants have the lowest price, the first one of the merchant counts.
  const sorted = prices.toSorted((a, b) => Number(a.amount) - Number(b.amount));
  const [lowest, highest] = [sorted[0], sorted.at(-1)] as [Price, Price];
  const { amount: min, currency, compareAt } = lowest;
  return { min, max: highest.amount, currency, ...(compareAt !== undefined && { compareAt }) };
}

export function toDocument(
  product: Product,
  defaultLocale: Locale,
  collections: ProductState["collections"] = [],
): ProductDocument {
  const { vendor, productType, tags, variants } = product;
  const [image] = product.images;

  function byLocale<T, U>(values: Localized<T>[], combine: (values: T[]) => U): ByLocale<U> {
    const entries = values.flatMap((value) => Object.entries(value));
    const locales = Map.groupBy(entries, ([locale]) =>
      locale === defaultLocale ? "default" : locale,
    );
    return Object.fromEntries(
      [...locales]
        .filter(([locale]) => isFieldName(locale))
        .map(([locale, values]) => [locale, combine(values.map(([, value]) => value))]),
    );
  }
  const toTexts = (values: Localized<string | string[]>[]): Texts =>
    byLocale(values, (texts) => unique(texts.flat()));
  const toCardText = (text: LocalizedText) => byLocale([text], ([value]) => value as string);
  const same = (texts: string[]) => toTexts([{ [defaultLocale]: texts }]);
  /** The catalog refuses a text without the default locale. */
  const inDefaultLocale = <T>(value: Localized<T>) => value[defaultLocale] as T;

  const options = variants.flatMap(({ options }) => options);
  const metafields = Object.entries(product.metafields);
  const prices = Map.groupBy(
    variants.flatMap(({ prices }) => Object.entries(prices)),
    ([market]) => market,
  );

  return {
    id: product.id,
    text: {
      title: toTexts([product.title]),
      description: toTexts([
        Object.fromEntries(
          Object.entries(product.description).map(([locale, html]) => [locale, toText(html)]),
        ),
      ]),
      vendor: same(vendor === undefined ? [] : [vendor]),
      productType: toTexts(productType ? [productType] : []),
      tags: same(tags),
      skus: same(variants.flatMap(({ sku }) => sku ?? [])),
      options: toTexts(options.flatMap(({ name, value }) => [name, value])),
      metafields: toTexts(
        metafields.flatMap(([, { type, value }]): Localized<string | string[]>[] => {
          if (type === "localizedText") return [value];
          return type === "string" ? [{ [defaultLocale]: value }] : [];
        }),
      ),
    },
    publishedIn: product.publishedIn,
    available: variants.some(({ available }) => available),
    ...(vendor !== undefined && { vendor }),
    ...(productType && { productType: inDefaultLocale(productType) }),
    tags,
    options: unique(
      options.map(({ name, value }) => pair(inDefaultLocale(name), inDefaultLocale(value))),
    ),
    metafields: metafields.flatMap(([key, { type, value }]) => {
      if (type === "number") return [];
      const values = type === "localizedText" ? inDefaultLocale<string | string[]>(value) : value;
      return [values].flat().map((each) => pair(key, each));
    }),
    numbers: metafields.flatMap(([key, { type, value }]) =>
      type === "number" ? { key, value } : [],
    ),
    prices: [...prices].map(([market, entries]) => {
      const range = toRange(entries.map(([, price]) => price));
      return { market, lowest: Number(range.min), highest: Number(range.max), range };
    }),
    collections,
    card: {
      title: toCardText(product.title),
      ...(product.handle && { handle: toCardText(product.handle) }),
      ...(image && {
        image: { url: image.url, ...(image.alt && { alt: toCardText(image.alt) }) },
      }),
    },
  };
}
