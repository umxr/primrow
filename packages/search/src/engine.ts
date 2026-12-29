import type { Locale, StoreId, ValueGroup } from "@primrow/core";
import type { ProductDocument } from "./document.ts";
import type { Synonyms } from "./synonyms.ts";

/** The lowest price of a product counts. A product without a price in the market is last. */
const PRICE_ORDERS = ["price_asc", "price_desc"] as const;
export const SORT_ORDERS = ["relevance", ...PRICE_ORDERS] as const;
/** The order "collection" is the order of the merchant. */
export const COLLECTION_SORT_ORDERS = ["collection", ...PRICE_ORDERS] as const;

/** The engine gives only the first products of a list, so `page * limit` has this maximum. */
export const MAX_RESULTS = 10_000;

/**
 * One condition for the products of a list. One of the values must be equal to the text of the
 * product in the default locale of the store, so that a filter finds the same products in each
 * language. The limits of a range are in the range.
 *
 * The filters "option", "price" and "available" are about variants: one variant must have them all.
 */
export type Filter =
  | { by: "vendor" | "productType" | "tag"; values: string[] }
  | { by: "option"; name: string; values: string[] }
  | { by: "metafield"; name: string; values: string[] }
  /** One number of the metafield must be in the range. */
  | ({ by: "number"; name: string } & Range)
  /** In the currency of the market. A variant without a price in the market is never in the range. */
  | ({ by: "price" } & Range)
  | { by: "available" };

export type Range = { min?: number; max?: number };

/**
 * A filter whose values the shopper wants to see. Each count tells how many products the shopper
 * gets with this value and with all other filters. The values of the filter itself do not count.
 */
export type Countable =
  { by: "vendor" | "productType" | "tag" | "available" | "price" } | NamedFilter;
/** A filter that only some stores have. */
export interface NamedFilter {
  by: "option" | "metafield" | "number";
  name: string;
}

export interface FilterCounts {
  /** The name of an option in the language of the shopper. */
  label?: string;
  /**
   * The value with the most products is first. A value without products is only in the list when it
   * is in the filters. Absent for "price" and "number". The value of "available" is "true".
   */
  values?: { value: string; label: string; count: number }[];
  /** Only for "price" and "number", and absent when no product has a number. */
  range?: { min: number; max: number };
}
/** The groups of one filter. */
export interface FilterGroups {
  filter: Countable;
  groups: ValueGroup[];
}
/** A filter has the values with the most products only. */
export const MAX_COUNTED_VALUES = 100;

/** The products that a rule of the merchant selects. */
export type RuleTarget =
  | { by: "id"; values: string[] }
  | { by: "available"; value: boolean }
  /** The products of these collections, by ID. An unknown collection has no products. */
  | { by: "collection"; values: string[] }
  | Extract<Filter, { values: string[] }>;

/**
 * What the merchant changes in one list. Pinned products are first, then boosted, then normal, then
 * buried. In each level, the products keep their usual order. For a product with more than one
 * action, the first of these wins: hide, pin, bury, boost.
 */
export interface ListRules {
  hide: RuleTarget[];
  /**
   * The IDs, in the order of the list. A pinned product does not need the words of a search, but it
   * needs the collection, the market and the filters.
   */
  pin: string[];
  bury: RuleTarget[];
  boost: RuleTarget[];
}

/** The action that decided the level of a product. */
export type RuleMark = "pin" | "bury" | "boost";

/** What each list of products needs. */
export interface ListQuery {
  locale: Locale;
  /** Only the products that are published in this market. */
  market: string;
  /** A product must have all of them. */
  filters?: Filter[];
  /** The answer has the values of each of these filters, in the same order. */
  counts?: Countable[];
  /**
   * The name of a group in a filter means all its values. A count has the group and not its values,
   * and a product with two values of a group counts one time.
   */
  groups?: FilterGroups[];
  /** An order by price has the products of the rules, but not their levels. */
  rules?: ListRules | undefined;
  /** The first page is 1. */
  page?: number;
  limit: number;
}

export interface SearchQuery extends ListQuery {
  /**
   * A product must have each word. The last word can be incomplete, and the products with the full
   * word come first. When no product has all words, a word can have a typing error. The filters and
   * the rules do not count for this. Without a text, the search finds all products.
   */
  text?: string | undefined;
  /** For the exact words of the text, and not for words with a typing error. */
  synonyms?: Synonyms | undefined;
  sort?: (typeof SORT_ORDERS)[number];
}

export interface CompletionQuery extends Omit<ListQuery, "page" | "filters" | "counts"> {
  /** As the text of a search, but the full words do not come first. */
  text: string;
  synonyms?: Synonyms | undefined;
}

export interface CollectionQuery extends ListQuery {
  /** The ID of the collection. */
  collection: string;
  sort?: (typeof COLLECTION_SORT_ORDERS)[number];
}

/** What a list of products shows, in the language and the market of the shopper. */
export interface ProductCard {
  id: string;
  handle?: string;
  title: string;
  vendor?: string;
  image?: { url: string; alt?: string };
  available: boolean;
  /** Absent when the product has no price in the market. */
  price?: PriceRange;
}

/** The amounts are decimal strings, as in the catalog. */
export interface PriceRange {
  min: string;
  max: string;
  currency: string;
  /** The amount before a reduction, of the variant with the lowest price. */
  compareAt?: string;
}

export interface SearchResult {
  products: ProductCard[];
  /** The number of products on all pages. */
  total: number;
  /** No product has all words of the text, so these products have only the most of them. */
  partial?: true;
  /** Only when the query asks for them. */
  counts?: FilterCounts[];
}

export interface StoreIndexes {
  /** The index that the searches use. The version is the DOCUMENT_VERSION of its documents. */
  live?: {
    name: string;
    version: number;
    /** The one that `createIndex` got. Absent in an index from an older version of Primrow. */
    defaultLocale?: Locale;
  };
  /** The names of indexes that a server did not complete or did not delete. */
  others: string[];
}

export interface IndexWrite {
  id: string;
  /** The engine ignores a write that has a lower revision than the document in the index. */
  revision: number;
  /** Without a document, the write deletes the product. */
  document?: ProductDocument;
}

/** The engine cannot accept the content of this product. */
export interface Refusal {
  id: string;
  code: string;
}

/** Has only a code, because a message of the engine can contain the text of a product. */
export class SearchEngineError extends Error {
  override name = "SearchEngineError";
  readonly code: string;
  constructor(code: string) {
    super(`The search engine failed: ${code}`);
    this.code = code;
  }
}

/** The engine cannot do this search, for example because the text has too many words. */
export class SearchRefusedError extends SearchEngineError {
  override name = "SearchRefusedError";
}

/**
 * Starts one search of the engine when its turn comes. Rejects when the turn does not come, and the
 * operation of the engine then rejects with the same error.
 */
export type InTurn = <T>(search: () => Promise<T>) => Promise<T>;

/**
 * The only contract between Primrow and a search engine.
 * No code outside this package may import an engine client.
 */
export interface SearchEngine {
  /** Rejects if the engine cannot serve searches. One index with a problem does not count. */
  ping(): Promise<void>;
  /** The processors of the engine tell how many searches it can do at the same time. */
  countProcessors(): Promise<number>;
  /**
   * Throws a SearchRefusedError when the same search always fails, and a different SearchEngineError
   * when it can operate later, for example because the store has no index yet.
   *
   * One request can need many searches of the engine, for example for its counts. Each of them
   * starts through `inTurn`.
   */
  search(storeId: StoreId, query: SearchQuery, inTurn?: InTurn): Promise<SearchResult>;
  /** The best products for a text that a shopper writes now. Has the errors of `search`. */
  complete(storeId: StoreId, query: CompletionQuery, inTurn?: InTurn): Promise<ProductCard[]>;
  /**
   * Gives no products for a collection that does not exist. Each error is a SearchEngineError, and
   * the same request can operate later.
   */
  listCollection(storeId: StoreId, query: CollectionQuery, inTurn?: InTurn): Promise<SearchResult>;
  /**
   * Tells which action of the rules each of these products has. A product without an action is not in
   * the answer. Has the errors of `listCollection`.
   */
  markRules(
    storeId: StoreId,
    query: { ids: string[]; rules: ListRules },
    inTurn?: InTurn,
  ): Promise<Map<string, RuleMark>>;
  /**
   * Gives the options, the metafields and the numbers that the products of the store have, or had
   * since the last new index. `partial` tells that the store has more options than this list. Has
   * the errors of `listCollection`.
   */
  listFilters(
    storeId: StoreId,
    inTurn?: InTurn,
  ): Promise<{ filters: NamedFilter[]; partial?: true }>;
  /** Asks the servers to make a new index of all products. Does not wait for it. */
  requestRebuild(storeId: StoreId): Promise<void>;

  // Only the indexer uses the operations below. It must have the lock of the store.
  /** Without a store, gives the indexes of all stores in one request. */
  readIndexes(storeId?: StoreId): Promise<Map<StoreId, StoreIndexes>>;
  /** For the operator. Gives the names of the indexes that lost data, so that they cannot answer. */
  listDamagedIndexes(): Promise<string[]>;
  /**
   * Gives the name of an empty index that no search uses. Rejects when it cannot accept writes. The
   * default locale of the store tells which rules the words of its products have.
   */
  createIndex(storeId: StoreId, defaultLocale: Locale): Promise<string>;
  /** Rejects when the index does not exist. The indexer must then try all writes again. */
  write(index: string, writes: readonly IndexWrite[]): Promise<Refusal[]>;
  /** Changes the searches to this index without an interruption, and deletes the previous one. */
  makeLive(storeId: StoreId, index: string, previous?: string): Promise<void>;
  /** Deletes all of these indexes or none. The live index, if there is one, stays live. */
  deleteIndexes(storeId: StoreId, indexes: readonly string[], live?: string): Promise<void>;
  close(): Promise<void>;
}
