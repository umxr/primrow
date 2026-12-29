import type { StoreCatalog } from "@primrow/core";
import type { Graphql } from "./api.ts";
import { type ChangedCollection, COUNT, changedSince, pagesOf } from "./changed-items.ts";
import type { FoundItem } from "./changes.ts";
import type { Page } from "./plan.ts";
import { MAX_COUNT } from "./read-item.ts";

/** One page of the collections that changed since a time. */
export interface Place {
  since: Date;
  after: string | null;
}

/**
 * Selects the collections with a different number of products than in the catalog. Shopify also gives
 * a collection a new time when a product in it changes, so the time alone does not tell a move.
 */
export async function selectMoved(
  store: StoreCatalog,
  changed: readonly ChangedCollection[],
): Promise<FoundItem[]> {
  if (changed.length === 0) return [];
  // The catalog does not have a collection that is not in the Online Store.
  const ids = changed.map(({ id }) => id);
  const { collections } = await store.findCollections({ ids, page: 1, limit: ids.length });
  const saved = new Map(collections.map(({ id, products }) => [id, products]));
  return changed.flatMap(({ id, updatedAt, productsCount }) => {
    const before = saved.get(id);
    if (before === undefined || !productsCount) return [];
    const { count } = productsCount;
    // Shopify does not count further than this, so two longer lists have no count to compare.
    if (count === Math.min(before, MAX_COUNT + 1)) return [];
    return [{ id, updatedAt, pages: pagesOf(count) }];
  });
}

/** Asks for one page of the changed collections. Gives the place of the next page, if there is one. */
export async function findMovedCollections(
  graphql: Graphql,
  store: StoreCatalog,
  { since, after }: Place,
): Promise<{ moved: FoundItem[]; next: Place | undefined }> {
  const { page } = await graphql<{ page: Page<ChangedCollection> }>(
    changedSince("collections", since, COUNT),
    { after },
  );
  const next = page.pageInfo.hasNextPage ? { since, after: page.pageInfo.endCursor } : undefined;
  return { moved: await selectMoved(store, page.nodes), next };
}
