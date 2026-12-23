import type { Locale, StoreId } from "@primrow/core";
import type { ProductDocument } from "./document.ts";

export interface SearchQuery {
  /** A product must have each word. */
  text: string;
  locale: Locale;
  /** Only the products that are published in this market. */
  market: string;
  limit: number;
}

export interface SearchResult {
  /** The IDs of the best products. */
  ids: string[];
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

/**
 * The only contract between Primrow and a search engine.
 * No code outside this package may import an engine client.
 */
export interface SearchEngine {
  /** Rejects if the engine cannot serve searches. One index with a problem does not count. */
  ping(): Promise<void>;
  /** Rejects when the store has no index. */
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
