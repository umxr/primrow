import type { CollectionSummary, StoreCatalog } from "@primrow/core";
import type { Graphql } from "./api.ts";

/** Shopify refuses a query of more than 1,000 points. This one is below it with a point for each ID. */
export const MAX_PRODUCTS_OF_LOOK = 10;
const MAX_COLLECTIONS = 50;

interface ProductNode {
  id: string;
  collections: { nodes: { id: string }[]; pageInfo: { hasNextPage: boolean } };
}

/** Shopify gives null for a product that it does not have now. */
const COLLECTIONS_OF_PRODUCTS = `query ($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Product {
      id
      collections(first: ${MAX_COLLECTIONS}) { nodes { id } pageInfo { hasNextPage } }
    }
  }
}`;

/**
 * Finds the collections of the catalog that one of the products went into or out of. Shopify sends no
 * webhook for a collection when a change of a product does this, for example a new tag. The caller
 * must read the collection again, because only the collection has the order of its products.
 */
export async function findMovedCollections(
  graphql: Graphql,
  store: StoreCatalog,
  productIds: readonly string[],
): Promise<CollectionSummary[]> {
  const { nodes } = await graphql<{ nodes: (ProductNode | null)[] }>(COLLECTIONS_OF_PRODUCTS, {
    ids: productIds,
  });
  const saved = await store.readCollectionsOf(productIds);
  const moved = new Set<string>();
  for (const node of nodes) {
    if (!node) continue;
    const present = new Set(node.collections.nodes.map(({ id }) => id));
    const before = saved.get(node.id) ?? new Set<string>();
    for (const id of present) if (!before.has(id)) moved.add(id);
    // A product in more collections than one page has can also be in the ones that are not there.
    if (node.collections.pageInfo.hasNextPage) continue;
    for (const id of before) if (!present.has(id)) moved.add(id);
  }
  if (moved.size === 0) return [];
  // The catalog does not have a collection that is not in the Online Store.
  return (await store.findCollections({ ids: [...moved], page: 1, limit: moved.size })).collections;
}
