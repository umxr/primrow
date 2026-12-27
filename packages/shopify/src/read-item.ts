import { setTimeout as sleep } from "node:timers/promises";
import { type Graphql, ShopifyError } from "./api.ts";
import type { Line } from "./bulk.ts";
import {
  type Item,
  isProductId,
  type Selection,
  type SortOrder,
  selectCollection,
  selectProduct,
} from "./items.ts";
import type { Page, Plan } from "./plan.ts";

/** Shopify refuses a query that can cost too much, for example for 50 markets and 20 locales. */
const PAGE_SIZES = [250, 50, 10] as const;

/** The smallest plan of Shopify gives the points for some more reads in this time. */
export const PAUSE_WHEN_THROTTLED_MS = 2000;
/** For one page. */
const MAX_PAUSES = 10;

/** Shopify gives one more than this for each longer list. */
export const MAX_COUNT = 25_000;

type Answer = {
  item:
    | (Line & { updatedAt: string; sortOrder?: string; productsCount?: { count: number } | null })
    | null;
};

export interface ReadItem extends Item {
  updatedAt: string;
  /** The order that a collection has now. */
  sortOrder?: string | undefined;
}

const selectPage = ({ name, filter, fields }: Selection["connections"][number]) => `
  ${name}(${filter ? `${filter}, ` : ""}first: $first, after: $after) {
    nodes { ${fields} }
    pageInfo { hasNextPage endCursor }
  }`;

/**
 * Reads one product or collection with the fields of the bulk query, and all pages of its lists.
 * Gives undefined when Shopify does not have it. A change between two pages can give a mix, but
 * Shopify sends a webhook for that change, and `updatedAt` is from before it. With `order`, the
 * products of a collection have that order.
 */
export async function readItem(
  graphql: Graphql,
  plan: Plan,
  id: string,
  order?: SortOrder,
): Promise<ReadItem | undefined> {
  const [type, ownFields, { fields, connections }] = isProductId(id)
    ? ["product", "updatedAt", selectProduct(plan)]
    : ["collection", "updatedAt sortOrder productsCount { count }", selectCollection(plan, order)];
  const sizes = PAGE_SIZES.values();
  let first = sizes.next().value;

  async function read(selection: string, after: string | null = null) {
    const query = `query ($id: ID!, $first: Int!, $after: String) {
      item: ${type}(id: $id) { ${selection} }
    }`;
    let pauses = 0;
    for (;;) {
      try {
        return (await graphql<Answer>(query, { id, first, after })).item;
      } catch (error) {
        if (!(error instanceof ShopifyError)) throw error;
        // A new start of the read asks for all previous pages again.
        if (error.isThrottled && after !== null && pauses < MAX_PAUSES) {
          pauses++;
          await sleep(PAUSE_WHEN_THROTTLED_MS);
          continue;
        }
        const isTooLarge = error.codes.includes("MAX_COST_EXCEEDED");
        const smaller = isTooLarge && sizes.next().value;
        if (!smaller) throw error;
        first = smaller;
      }
    }
  }

  const root = await read(`${ownFields} ${fields} ${connections.map(selectPage).join("")}`);
  if (!root) return undefined;
  const children: Line[] = [];
  for (const connection of connections) {
    let page = root[connection.name] as Page<Line>;
    children.push(...page.nodes);
    while (page.pageInfo.hasNextPage) {
      const next = await read(selectPage(connection), page.pageInfo.endCursor);
      if (!next) return undefined;
      page = next[connection.name] as Page<Line>;
      children.push(...page.nodes);
    }
  }
  // Shopify has a limit for the length of a list, and does not say what happens there. A short list
  // must not replace the complete one of the import.
  if ((root.productsCount?.count ?? 0) > MAX_COUNT && children.length <= MAX_COUNT) {
    throw new ShopifyError(`Shopify gave only ${children.length} products of the collection`, 200);
  }
  return { root, children, updatedAt: root.updatedAt, sortOrder: root.sortOrder };
}
