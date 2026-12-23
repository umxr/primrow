/**
 * The words that the acceptance tests use for the catalog. They are not the design of the core
 * types: `packages/core` can use other names, types and tables.
 *
 * `packages/core/src/acceptance-driver.ts` connects the two. It exports `driver: CatalogDriver`.
 * It can only translate names and shapes. A filter, a default value or a check in the driver hides
 * a fault in the core, so it belongs in the core.
 */
export interface CatalogDriver {
  /** Applies the database migrations to an empty PostgreSQL database. */
  migrate(databaseUrl: string): Promise<void>;
  open(databaseUrl: string): Promise<Catalog>;
}

export interface Catalog {
  /** Makes a store, which is the owner of all the data below, and returns its ID. */
  createStore(store: { defaultLocale: string }): Promise<string>;
  /** Each save adds the item, or replaces the item of that store that has the same ID. */
  saveMarket(storeId: string, market: Market): Promise<void>;
  saveProduct(storeId: string, product: Product): Promise<void>;
  saveCollection(storeId: string, collection: Collection): Promise<void>;

  /**
   * Gives what a shopper sees in one language and one market. A product that is not published in the
   * market does not exist for the shopper, also not as an ID in a collection.
   */
  readProduct(storeId: string, id: string, context: Context): Promise<ProductView | undefined>;
  readCollection(
    storeId: string,
    id: string,
    context: Context,
  ): Promise<CollectionView | undefined>;
  /** Gives all products of the store, for the merchant. This includes products that are not published. */
  listProductIds(storeId: string): Promise<string[]>;
  close(): Promise<void>;
}

export type Context = { locale: string; market: string };

/** One text for each locale, such as `{ en: "Shirt", de: "Hemd" }`. */
export type LocalizedText = Record<string, string>;

/** IDs of markets, products, variants and collections come from the platform of the merchant. */
export type Market = { id: string; currency: string };

export type Product = {
  id: string;
  title: LocalizedText;
  description: LocalizedText;
  /** The IDs of the markets that show the product. A draft has an empty list. */
  publishedIn: string[];
  variants: Variant[];
  metafields: Record<string, string | number | boolean | LocalizedText>;
};

export type Variant = {
  id: string;
  options: { name: LocalizedText; value: LocalizedText }[];
  prices: { market: string; amount: number; currency: string }[];
};

export type Collection = { id: string; title: LocalizedText; productIds: string[] };

export type ProductView = {
  id: string;
  title: string;
  description: string;
  variants: {
    id: string;
    options: { name: string; value: string }[];
    price?: { amount: number; currency: string } | undefined;
  }[];
  metafields: Record<string, string | number | boolean>;
};

export type CollectionView = { id: string; title: string; productIds: string[] };
