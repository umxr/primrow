import type { Product } from "./catalog-driver.ts";

/**
 * The words that the acceptance tests use for the index, until the public API can search.
 * `packages/search/src/acceptance-driver.ts` exports `driver: SearchDriver`. It can only translate
 * names and shapes. The Primrow server fills the index, not the driver.
 */
export interface SearchDriver {
  open(urls: { database: string; engine: string }): Promise<SearchTools>;
}

export interface SearchTools {
  /** Makes these products the only products of the store, as a new import does. */
  replaceProducts(storeId: string, products: Product[]): Promise<void>;
  deleteStore(storeId: string): Promise<void>;
  /**
   * Gives the IDs of all products that have each word of the text, and that a shopper can see in
   * this language and market. Rejects when the store has no index.
   */
  search(
    storeId: string,
    query: { text: string; locale: string; market: string },
  ): Promise<string[]>;
  /** The number of products that `search` finds, without the products. It also rejects. */
  count(storeId: string, query: { text: string; locale: string; market: string }): Promise<number>;
  /** Asks the servers to make the full index of a store again, and does not wait for it. */
  requestRebuild(storeId: string): Promise<void>;
  /** Tells which index the searches use now. It changes with each rebuild. */
  liveIndex(storeId: string): Promise<string | undefined>;
  close(): Promise<void>;
}
