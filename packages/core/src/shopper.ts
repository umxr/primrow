import type {
  Collection,
  Locale,
  Localized,
  Product,
  ShopperCollection,
  ShopperContext,
  ShopperProduct,
} from "./model.ts";

type Translate = <T>(value: Localized<T>) => T;

/** Ignores inherited names, because a request can contain a locale such as "constructor". */
function ownValue<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function translator(owner: string, locale: Locale, defaultLocale: Locale): Translate {
  return (value) => {
    const found = ownValue(value, locale) ?? ownValue(value, defaultLocale);
    if (found === undefined) {
      throw new Error(`${owner} has a text without the default locale "${defaultLocale}"`);
    }
    return found;
  };
}

/** Names each field, so that a new field of the merchant does not show to shoppers by accident. */
function translateProduct(
  product: Product,
  locale: Locale,
  defaultLocale: Locale,
  market?: string,
): ShopperProduct {
  const translate = translator(`Product "${product.id}"`, locale, defaultLocale);
  const { id, handle, title, description, vendor, productType, tags } = product;
  return {
    id,
    ...(handle && { handle: translate(handle) }),
    title: translate(title),
    description: translate(description),
    ...(vendor !== undefined && { vendor }),
    ...(productType && { productType: translate(productType) }),
    tags,
    images: product.images.map(({ url, alt }) => ({ url, ...(alt && { alt: translate(alt) }) })),
    variants: product.variants.map(({ id, sku, available, options, prices }) => {
      const price = market === undefined ? undefined : ownValue(prices, market);
      return {
        id,
        ...(sku !== undefined && { sku }),
        available,
        options: options.map(({ name, value }) => ({
          name: translate(name),
          value: translate(value),
        })),
        ...(price && { price }),
      };
    }),
    metafields: Object.fromEntries(
      Object.entries(product.metafields).map(([key, { type, value }]) => [
        key,
        type === "localizedText" ? translate<string | string[]>(value) : value,
      ]),
    ),
  };
}

/** Gives undefined when the product is not published in the market. */
export function productForShopper(
  product: Product,
  { locale, market }: ShopperContext,
  defaultLocale: Locale,
): ShopperProduct | undefined {
  if (!product.publishedIn.includes(market)) return undefined;
  return translateProduct(product, locale, defaultLocale, market);
}

/** The caller gives a collection that contains only the products of the market. */
export function collectionForShopper(
  collection: Collection,
  locale: Locale,
  defaultLocale: Locale,
): ShopperCollection {
  const translate = translator(`Collection "${collection.id}"`, locale, defaultLocale);
  const { id, handle, title, description, productIds } = collection;
  return {
    id,
    ...(handle && { handle: translate(handle) }),
    title: translate(title),
    ...(description && { description: translate(description) }),
    productIds,
  };
}

/** Throws if a shopper with the default locale cannot read each text. */
export function checkProduct(product: Product, defaultLocale: Locale): void {
  translateProduct(product, defaultLocale, defaultLocale);
  for (const [key, { type, value }] of Object.entries(product.metafields)) {
    // JSON changes these numbers to null without an error.
    if (type === "number" && ![value].flat().every(Number.isFinite)) {
      throw new Error(`Product "${product.id}" has a metafield "${key}" that is not a number`);
    }
  }
}

export function checkCollection(collection: Collection, defaultLocale: Locale): void {
  collectionForShopper(collection, defaultLocale, defaultLocale);
}
