import type { Locale, Localized, Product } from "@primrow/core";

/**
 * Increase it with each change of the document or of its mapping. The servers then make a new index
 * for each store.
 */
export const DOCUMENT_VERSION = 1;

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
type Texts = Record<string, string[]>;

export interface ProductDocument {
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
  prices: { market: string; currency: string; lowest: number; highest: number }[];
}

/** One value for a name and its value. The name has no "=", so that two pairs are never equal. */
const pair = (name: string, value: unknown) => `${encodeURIComponent(name)}=${value}`;

/** The locale of a request becomes a part of a field name, where "*" means all locales. */
export const isFieldName = (locale: Locale) => /^[\w-]+$/.test(locale);

/** An opening "<" of a tag has no space after it, and "a < b" is not a tag. */
const withoutTags = (html: string) => html.replace(/<[a-z/!][^<>]*>/gi, " ");

const unique = <T>(values: T[]) => [...new Set(values)];

export function toDocument(product: Product, defaultLocale: Locale): ProductDocument {
  const { vendor, productType, tags, variants } = product;

  function toTexts(values: Localized<string | string[]>[]): Texts {
    const entries = values.flatMap((value) => Object.entries(value));
    const locales = Map.groupBy(entries, ([locale]) =>
      locale === defaultLocale ? "default" : locale,
    );
    return Object.fromEntries(
      [...locales]
        .filter(([locale]) => isFieldName(locale))
        .map(([locale, texts]) => [locale, unique(texts.flatMap(([, text]) => text))]),
    );
  }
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
    text: {
      title: toTexts([product.title]),
      description: toTexts([
        Object.fromEntries(
          Object.entries(product.description).map(([locale, html]) => [locale, withoutTags(html)]),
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
      const amounts = entries.map(([, { amount }]) => Number(amount));
      return {
        market,
        currency: entries[0]?.[1].currency ?? "",
        lowest: Math.min(...amounts),
        highest: Math.max(...amounts),
      };
    }),
  };
}
