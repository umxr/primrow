import { MAX_COUNT } from "./read-item.ts";

/** A larger collection waits as long as one with 250,000 products. */
const MAX_PAGES = 1000;

/** Without the quotes, Shopify reads only the hour of the time. */
export const changedSince = (type: string, since: Date, fields = "") => `query ($after: String) {
  page: ${type}(
    first: 250, after: $after, sortKey: ID,
    query: "updated_at:>='${since.toISOString().replace(/\.\d+/, "")}'"
  ) {
    nodes { id updatedAt ${fields} }
    pageInfo { hasNextPage endCursor }
  }
}`;

export interface ChangedCollection {
  id: string;
  updatedAt: string;
  productsCount: { count: number } | null;
}
export const COUNT = "productsCount { count }";

/** The number of queries for all products of a collection. */
export const pagesOf = (count: number) =>
  count > MAX_COUNT ? MAX_PAGES : Math.max(1, Math.ceil(count / 250));
