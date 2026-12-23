import type { Locale, StoreId } from "@primrow/core";
import type { ProductDocument } from "./document.ts";

export const SORT_ORDERS = ["relevance", "price_asc", "price_desc"] as const;

/** The engine gives only the first products of a search, so `page * limit` has this maximum. */
export const MAX_RESULTS = 10_000;

export interface SearchQuery {
  /** A product must have each word. Without a text, the search finds all products. */
  text?: string | undefined;
  locale: Locale;
  /** Only the products that are published in this market. */
  market: string;
  /** The lowest price of a product counts. A product without a price in the market is last. */
  sort?: (typeof SORT_ORDERS)[number];
  /** The first page is 1. */
  page?: number;
  limit: number;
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
  /** The number of all products that the search found. */
  total: number;
}

export interface StoreIndexes {
  /** The index that the searches use. The version is the DOCUMENT_VERSION of its documents. */
  live?: { name: string; version: number };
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
 * The only contract between Primrow and a search engine.
 * No code outside this package may import an engine client.
 */
export interface SearchEngine {
  /** Rejects if the engine cannot serve searches. One index with a problem does not count. */
  ping(): Promise<void>;
  /**
   * Throws a SearchRefusedError when the same search always fails, and a different SearchEngineError
   * when it can operate later, for example because the store has no index yet.
   */
  search(storeId: StoreId, query: SearchQuery): Promise<SearchResult>;
  /** Asks the servers to make a new index of all products. Does not wait for it. */
  requestRebuild(storeId: StoreId): Promise<void>;

  // Only the indexer uses the operations below. It must have the lock of the store.
  /** Without a store, gives the indexes of all stores in one request. */
  readIndexes(storeId?: StoreId): Promise<Map<StoreId, StoreIndexes>>;
  /** Gives the name of an empty index that no search uses. Rejects when it cannot accept writes. */
  createIndex(storeId: StoreId): Promise<string>;
  /** Rejects when the index does not exist. The indexer must then try all writes again. */
  write(index: string, writes: readonly IndexWrite[]): Promise<Refusal[]>;
  /** Changes the searches to this index without an interruption, and deletes the previous one. */
  makeLive(storeId: StoreId, index: string, previous?: string): Promise<void>;
  /** Deletes all of these indexes or none. The live index, if there is one, stays live. */
  deleteIndexes(storeId: StoreId, indexes: readonly string[], live?: string): Promise<void>;
  close(): Promise<void>;
}
