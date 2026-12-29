declare const storeIdBrand: unique symbol;
/** The brand prevents the use of an ID from a platform as the ID of a store. */
export type StoreId = string & { readonly [storeIdBrand]: true };

/**
 * Gives SQL that is true or false for the store with this ID. The ID is the name of a column, such as
 * "store.id". The core knows no platform, so a connector tells here what it knows about a store.
 */
export type StoreCondition = (storeId: string) => string;
export const NOBODY_LEFT: StoreCondition = () => "false";

export class UnknownStoreError extends Error {
  override name = "UnknownStoreError";
}

/** A language tag, such as "de" or "pt-BR". The model compares the full tag, with its case. */
export type Locale = string;

/** One value for each locale. Each value must have the default locale of the store. */
export type Localized<T> = Record<Locale, T>;
export type LocalizedText = Localized<string>;

/** The amount is a decimal string, such as "19.90", because a floating point number loses money. */
export type Money = { amount: string; currency: string };

/**
 * `compareAt` is the amount before a reduction, in the same currency. The core does not compare the
 * currency with the currency of the market, so the connector must send the correct one.
 */
export type Price = Money & { compareAt?: string };

/**
 * IDs of markets, products, variants and collections come from the platform of the merchant.
 * Primrow only compares them.
 */
export type Market = {
  id: string;
  currency: string;
  /** The codes of its countries, such as "GB". More than one market can have a country. */
  countries?: string[];
};

export type Product = {
  id: string;
  handle?: LocalizedText;
  title: LocalizedText;
  description: LocalizedText;
  vendor?: string;
  productType?: LocalizedText;
  tags: string[];
  images: Image[];
  /** The IDs of the markets that show the product. A draft has an empty list. */
  publishedIn: string[];
  variants: Variant[];
  metafields: Record<string, Metafield>;
};

export type Image = { url: string; alt?: LocalizedText };

export type Variant = {
  /** Unique in the product. Some platforms use the same variant ID in each product. */
  id: string;
  sku?: string;
  available: boolean;
  options: { name: LocalizedText; value: LocalizedText }[];
  /** The key is the ID of the market. */
  prices: Record<string, Price>;
};

/** An additional field of the merchant. The type tells how to filter and sort its value. */
export type Metafield =
  | { type: "string"; value: string | string[] }
  | { type: "number"; value: number | number[] }
  | { type: "boolean"; value: boolean }
  | { type: "localizedText"; value: LocalizedText | Localized<string[]> };

export type Collection = {
  id: string;
  handle?: LocalizedText;
  title: LocalizedText;
  description?: LocalizedText;
  /** In the order of the merchant. An ID can refer to a product that Primrow does not have yet. */
  productIds: string[];
};

export type ShopperContext = { locale: Locale; market: string };

export type ShopperProduct = {
  id: string;
  handle?: string;
  title: string;
  description: string;
  vendor?: string;
  productType?: string;
  tags: string[];
  images: { url: string; alt?: string }[];
  variants: ShopperVariant[];
  metafields: Record<string, string | string[] | number | number[] | boolean>;
};

export type ShopperVariant = {
  id: string;
  sku?: string;
  available: boolean;
  options: { name: string; value: string }[];
  /** Absent when the variant has no price in the market. */
  price?: Price;
};

export type ShopperCollection = {
  id: string;
  handle?: string;
  title: string;
  description?: string;
  productIds: string[];
};
