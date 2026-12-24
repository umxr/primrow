import type { Locale, Localized, LocalizedText, Price, Product, ProductState } from "@primrow/core";
import { decodeHTML } from "entities";
import type { PriceRange } from "./engine.ts";
import { toSearchable } from "./words.ts";

/**
 * Increase it with each change of the document or of its mapping. The servers then make a new index
 * for each store.
 */
export const DOCUMENT_VERSION = 5;

/** Each word has the same importance in one field. Fewer fields make each search faster. */
export const TEXT_FIELDS = [
  "title",
  /** Vendor, product type, tags and options. */
  "attributes",
  "skus",
  /** Also the metafields, because some of them are long texts. */
  "description",
] as const;

export type TextField = (typeof TEXT_FIELDS)[number];

/** The key is "default" for the default locale of the store, and else the locale. */
export type ByLocale<T> = Record<string, T>;
type Texts = ByLocale<string[]>;
/** The key is the `toField` of the ID of a market or of the key of a metafield. */
type ByField<T> = Record<string, T>;

export interface ProductDocument {
  /** Gives products with the same price one fixed order, so that no product is on two pages. */
  id: string;
  /** For the words of a shopper. */
  text: Record<TextField, Texts>;

  // The other fields are for filters and sort orders. A text has its value in the default locale,
  // because each product has that value, and a filter must find the same products in each language.
  /** The IDs of the markets. */
  publishedIn: string[];
  /** True when a shopper can buy one or more variants. */
  available: boolean;
  vendor?: string;
  productType?: string;
  tags: string[];
  /** See `pair`. One field for all of them is sufficient, because a filter needs the exact text. */
  options: string[];
  metafields: string[];
  /** A list with keys and values needs a nested search, and some of these stop the engine. */
  numbers: ByField<number | number[]>;
  /** The lowest price in each market. */
  lowest: ByField<number>;
  collections: ProductState["collections"];
  /** For two or more filters that must be true for the same variant. */
  variants: { options: string[]; available: boolean; prices: ByField<number> }[];

  // The engine cannot search in the fields below. They are only for the answer of a search.
  prices: { market: string; range: PriceRange }[];
  card: {
    title: ByLocale<string>;
    handle?: ByLocale<string>;
    image?: { url: string; alt?: ByLocale<string> };
  };
}

/** One value for a name and its value. The name has no "=", so that two pairs are never equal. */
export const pair = (name: string, value: unknown) => `${encodeURIComponent(name)}=${value}`;

/** Makes one field name of each text. In a field name, "." makes a field in a field and "*" means all. */
export const toField = (text: string) =>
  encodeURIComponent(text).replaceAll(".", "%2E").replaceAll("*", "%2A");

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
    byLocale(values, (texts) => unique(texts.flat().flatMap(toSearchable)));
  const toCardText = (text: LocalizedText) => byLocale([text], ([value]) => value as string);
  const same = (texts: string[]) => ({ [defaultLocale]: texts });
  /** The catalog refuses a text without the default locale. */
  const inDefaultLocale = <T>(value: Localized<T>) => value[defaultLocale] as T;

  const options = variants.flatMap(({ options }) => options);
  const toPair = ({ name, value }: (typeof options)[number]) =>
    pair(inDefaultLocale(name), inDefaultLocale(value));
  const metafields = Object.entries(product.metafields);
  const byMarket = Map.groupBy(
    variants.flatMap(({ prices }) => Object.entries(prices)),
    ([market]) => market,
  );
  const prices = [...byMarket].map(([market, entries]) => ({
    market,
    range: toRange(entries.map(([, price]) => price)),
  }));

  return {
    id: product.id,
    text: {
      title: toTexts([product.title]),
      attributes: toTexts([
        same(vendor === undefined ? tags : [vendor, ...tags]),
        ...(productType ? [productType] : []),
        ...options.flatMap(({ name, value }) => [name, value]),
      ]),
      skus: toTexts([same(variants.flatMap(({ sku }) => sku ?? []))]),
      description: toTexts([
        Object.fromEntries(
          Object.entries(product.description).map(([locale, html]) => [locale, toText(html)]),
        ),
        ...metafields.flatMap(([, { type, value }]): Localized<string | string[]>[] => {
          if (type === "localizedText") return [value];
          return type === "string" ? [{ [defaultLocale]: value }] : [];
        }),
      ]),
    },
    publishedIn: product.publishedIn,
    available: variants.some(({ available }) => available),
    ...(vendor !== undefined && { vendor }),
    ...(productType && { productType: inDefaultLocale(productType) }),
    tags,
    options: unique(options.map(toPair)),
    metafields: metafields.flatMap(([key, { type, value }]) => {
      if (type === "number") return [];
      const values = type === "localizedText" ? inDefaultLocale<string | string[]>(value) : value;
      return [values].flat().map((each) => pair(key, each));
    }),
    numbers: Object.fromEntries(
      metafields.flatMap(([key, { type, value }]) =>
        type === "number" ? [[toField(key), value]] : [],
      ),
    ),
    lowest: Object.fromEntries(
      prices.map(({ market, range }) => [toField(market), Number(range.min)]),
    ),
    collections,
    variants: variants.map(({ options, available, prices }) => ({
      options: options.map(toPair),
      available,
      prices: Object.fromEntries(
        Object.entries(prices).map(([market, { amount }]) => [toField(market), Number(amount)]),
      ),
    })),
    prices,
    card: {
      title: toCardText(product.title),
      ...(product.handle && { handle: toCardText(product.handle) }),
      ...(image && {
        image: { url: image.url, ...(image.alt && { alt: toCardText(image.alt) }) },
      }),
    },
  };
}
