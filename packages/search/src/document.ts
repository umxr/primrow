import type { Locale, Localized, LocalizedText, Price, Product, ProductState } from "@primrow/core";
import { decodeHTML } from "entities";
import type { PriceRange } from "./engine.ts";
import { toSearchable, typeKeysOf } from "./words.ts";

/**
 * Increase it with each change of the document, of its mapping or of the word rules. The servers then
 * make a new index for each store. Without a new version, an index keeps the old rules.
 */
export const DOCUMENT_VERSION = 10;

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

/** All values of some variants of a product. They answer one filter about variants without a nested search. */
interface VariantValues {
  /** See `pair`. */
  options: string[];
  /** For each market. */
  prices: ByField<number[]>;
}
/** The field with the values of all variants, and the field with those that a shopper can buy. */
export const SCOPES = ["every", "buyable"] as const;

/**
 * Each option value has the prices of all markets. A product with 2,048 different values in three
 * options then made a document of 38 MB, and that stopped the engine. A few values with many
 * different prices also fill its memory.
 */
export const MAX_CHOICES = 500;
const MAX_CHOICE_PRICES = 20_000;
/** Each choice repeats the names and the values of the other options, and these can be long. */
const MAX_CHOICES_LENGTH = 1_000_000;
/**
 * The labels of one product, in letters. With 20 languages, the labels of a large product were six
 * times larger than the rest of its document. A value without a label shows its default text.
 */
const MAX_LABELS_LENGTH = 500_000;
/** The index ignores a longer value. */
export const MAX_EXACT_LENGTH = 1024;

export interface ProductDocument {
  /** Gives products with the same price one fixed order, so that no product is on two pages. */
  id: string;
  /** For the words of a shopper. */
  text: Record<TextField, Texts>;
  /** See `typeKeysOf`. A product whose type is in the search comes before its accessories. */
  types: Texts;

  // The other fields are for filters and sort orders. A text has its value in the default locale,
  // because each product has that value, and a filter must find the same products in each language.
  /** The IDs of the markets. */
  publishedIn: string[];
  /** True when a shopper can buy one or more variants. */
  available: boolean;
  vendor?: string;
  productType?: string;
  tags: string[];
  /** Each metafield has its own field, because the engine counts the values of one small field fast. */
  metafields: ByField<string[]>;
  /** A list with keys and values needs a nested search, and some of these stop the engine. */
  numbers: ByField<number | number[]>;
  /**
   * The lowest and the highest price in each market tell if all prices are in a range. `highest` is
   * absent when a variant has no price in the market.
   */
  every: VariantValues & { lowest: ByField<number>; highest: ByField<number> };
  buyable: VariantValues & { lowest: ByField<number>; highest: ByField<number> };
  collections: ProductState["collections"];
  /**
   * For two filters about the same variant: each option value, and the values of its variants. Empty
   * when `manyChoices` is true, and `variants` then gives the answer in more time.
   */
  choices: { option: string; every: VariantValues; buyable: VariantValues }[];
  manyChoices: boolean;
  /** For more filters about the same variant. */
  variants: { options: string[]; available: boolean; prices: ByField<number> }[];
  /** See `label`. The texts of filter values in the other languages. */
  labels: ByLocale<string[]>;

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

/** Gives the name of a `pair`. */
export const nameOf = (pair: string) => decodeURIComponent(pair.slice(0, pair.indexOf("=")));

/**
 * The text of a filter value in a different language. The filter is the name in the API, such as
 * "option.Color", and "option" is for the names of the options.
 */
export const label = (filter: string, value: string, text: string) =>
  JSON.stringify([filter, value, text]);
/** The start of each label of a filter, or of one of its values. */
export const labelStart = (...parts: [filter: string, value?: string]) =>
  `${JSON.stringify(parts).slice(0, -1)},`;

/** Makes one field name of each text. In a field name, "." makes a field in a field and "*" means all. */
export const toField = (text: string) =>
  encodeURIComponent(text).replaceAll(".", "%2E").replaceAll("*", "%2A");

/** Gives the text of a `toField`. */
export const fromField = (field: string) => decodeURIComponent(field);

/** The locale of a request becomes a part of a field name, where "*" means all locales. */
export const isFieldName = (locale: Locale) => /^[\w-]+$/.test(locale);

/**
 * An opening "<" of a tag has no space after it, and "a < b" is not a tag. The entities come last,
 * because "&lt;b&gt;" is a text about a tag.
 */
const toText = (html: string) => decodeHTML(html.replace(/<[a-z/!][^<>]*>/gi, " "));

const unique = <T>(values: T[]) => [...new Set(values)];

type Variant = ProductDocument["variants"][number];

function toValues(variants: Variant[]): VariantValues {
  const prices = Map.groupBy(
    variants.flatMap(({ prices }) => Object.entries(prices)),
    ([market]) => market,
  );
  return {
    options: unique(variants.flatMap(({ options }) => options)),
    prices: Object.fromEntries(
      [...prices].map(([market, entries]) => [market, unique(entries.map(([, price]) => price))]),
    ),
  };
}

function toValuesWithLimits(variants: Variant[]) {
  const values = toValues(variants);
  const all = Object.entries(values.prices);
  const isComplete = (market: string) => variants.every(({ prices }) => market in prices);
  return {
    ...values,
    lowest: Object.fromEntries(all.map(([market, prices]) => [market, Math.min(...prices)])),
    highest: Object.fromEntries(
      all.flatMap(([market, prices]) =>
        isComplete(market) ? [[market, Math.max(...prices)]] : [],
      ),
    ),
  };
}

const buyableOf = (variants: Variant[]) => variants.filter(({ available }) => available);

/** Gives undefined when the choices are too many for one document. */
function toChoices(variants: Variant[]): ProductDocument["choices"] | undefined {
  const byOption = Map.groupBy(
    variants.flatMap((variant) => variant.options.map((option) => ({ option, variant }))),
    ({ option }) => option,
  );
  if (byOption.size > MAX_CHOICES) return undefined;
  const choices = [...byOption].map(([option, entries]) => {
    const own = entries.map(({ variant }) => variant);
    return { option, every: toValues(own), buyable: toValues(buyableOf(own)) };
  });
  const values = choices.flatMap((choice) => SCOPES.map((scope) => choice[scope]));
  const sum = (lengths: number[]) => lengths.reduce((sum, length) => sum + length, 0);
  const priceCount = sum(
    values.flatMap(({ prices }) => Object.values(prices).map(({ length }) => length)),
  );
  const length = sum(values.flatMap(({ options }) => options.map(({ length }) => length)));
  return priceCount > MAX_CHOICE_PRICES || length > MAX_CHOICES_LENGTH ? undefined : choices;
}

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
  storeLocale = defaultLocale,
): ProductDocument {
  const { vendor, productType, tags, variants } = product;
  const [image] = product.images;

  function byLocale<T, U>(values: Localized<T>[], combine: (values: T[]) => U): ByLocale<U> {
    const entries = values.flatMap((value) => Object.entries(value));
    const locales = Map.groupBy(entries, ([locale]) =>
      locale === defaultLocale ? "default" : locale,
    );
    // The field "default" has the word rules of the store, and these texts need their own ones.
    const own = defaultLocale !== storeLocale && locales.get("default");
    if (own) locales.set(defaultLocale, own);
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

  const variantValues = variants.map(({ options, available, prices }) => ({
    options: options.map(toPair),
    available,
    prices: Object.fromEntries(
      Object.entries(prices).map(([market, { amount }]) => [toField(market), Number(amount)]),
    ),
  }));

  const choices = toChoices(variantValues);

  const labels = new Map<Locale, Set<string>>();
  let labelsLength = 0;
  /** Adds each text that is different from the text in the default locale. */
  function addLabels(filter: string, text: Localized<string | string[]>) {
    const values = [inDefaultLocale(text)].flat();
    for (const [locale, translated] of Object.entries(text)) {
      const texts = [translated].flat();
      // Without the same number of texts, nothing tells which text belongs to which value.
      if (locale === defaultLocale || !isFieldName(locale) || texts.length !== values.length) {
        continue;
      }
      const own = labels.get(locale) ?? new Set();
      labels.set(locale, own);
      for (const [index, value] of values.entries()) {
        const one = label(filter, value, texts[index] ?? value);
        if (texts[index] === value || own.has(one) || one.length > MAX_EXACT_LENGTH) continue;
        if (labelsLength + one.length > MAX_LABELS_LENGTH) return;
        labelsLength += one.length;
        own.add(one);
      }
    }
  }
  if (productType) addLabels("type", productType);
  for (const { name } of options) addLabels("option", name);
  for (const { name, value } of options) addLabels(`option.${inDefaultLocale(name)}`, value);
  for (const [key, { type, value }] of metafields) {
    if (type === "localizedText") addLabels(`metafield.${key}`, value);
  }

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
    types: byLocale(
      Object.entries(productType ?? {}).map(([locale, type]) => ({
        [locale]: typeKeysOf(type),
      })),
      (keys) => keys.flat(),
    ),
    publishedIn: product.publishedIn,
    available: variants.some(({ available }) => available),
    ...(vendor !== undefined && { vendor }),
    ...(productType && { productType: inDefaultLocale(productType) }),
    tags,
    metafields: Object.fromEntries(
      metafields.flatMap(([key, { type, value }]) => {
        if (type === "number") return [];
        const values = type === "localizedText" ? inDefaultLocale<string | string[]>(value) : value;
        return [[toField(key), [values].flat().map(String)]];
      }),
    ),
    numbers: Object.fromEntries(
      metafields.flatMap(([key, { type, value }]) =>
        type === "number" ? [[toField(key), value]] : [],
      ),
    ),
    every: toValuesWithLimits(variantValues),
    buyable: toValuesWithLimits(buyableOf(variantValues)),
    collections,
    choices: choices ?? [],
    manyChoices: !choices,
    variants: variantValues,
    labels: Object.fromEntries([...labels].map(([locale, own]) => [locale, [...own]])),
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
