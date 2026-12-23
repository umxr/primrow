import { inTransaction, type StoreId } from "@primrow/core";
import type { Pool } from "pg";
import type { Graphql } from "./api.ts";
import { mark } from "./changes.ts";
import { MANY_CHANGES, queueImportAfter } from "./import-queue.ts";
import type { Page, Plan } from "./plan.ts";
import type { Installation } from "./shopify.ts";

/**
 * One page of 250 prices costs 36 points. The smallest plan of Shopify gives 30,000 points between
 * two comparisons, so these pages use 6 % of them at most.
 */
const MAX_PAGES = 50;

export interface PricePosition {
  /** The price list of the next page. Empty at the start of a pass. */
  priceListId: string;
  /** The cursor and the number of the last variant of the previous page. */
  after: string | null;
  variantId: string;
  /**
   * An import at the end of the pass reads all products, so the pass marks no products. The first
   * pass needs it, because a price can change or go away between the first import and this pass.
   */
  needsImport: boolean;
}

export interface PriceComparison extends Installation {
  runId: string;
  storeId: StoreId;
  plan: Plan;
  /** Null before the first pass. */
  pricePosition: PricePosition | null;
}

interface FixedPrice {
  price: { amount: string };
  compareAtPrice: { amount: string } | null;
  variant: { id: string; product: { id: string } };
}

const PRICES = `query ($id: ID!, $after: String) {
  priceList(id: $id) {
    prices(originType: FIXED, first: 250, after: $after) {
      nodes { price { amount } compareAtPrice { amount } variant { id product { id } } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

/**
 * Shopify gives the prices in the order of the variants. A page thus has all prices from the end of
 * the previous page ($3) to its last variant ($4), or to the end of the list. Gives the products
 * with a difference from the last pass.
 */
const SAVE_PAGE = `
  with page as (
    select * from unnest($5::bigint[], $6::text[], $7::numeric[], $8::numeric[])
      as page (variant_id, product_id, amount, compare_at)
  ), removed as (
    delete from shopify_fixed_price old
    where shop = $1 and price_list_id = $2 and variant_id > $3
      and ($4::bigint is null or variant_id <= $4)
      and not exists (select from page where page.variant_id = old.variant_id)
    returning product_id
  ), saved as (
    insert into shopify_fixed_price as old
      (shop, price_list_id, variant_id, product_id, amount, compare_at)
    select $1, $2, variant_id, product_id, amount, compare_at from page
    on conflict (shop, price_list_id, variant_id) do update set
      product_id = excluded.product_id, amount = excluded.amount, compare_at = excluded.compare_at
    where (old.amount, old.compare_at) is distinct from (excluded.amount, excluded.compare_at)
    returning product_id
  )
  select product_id as id from removed union select product_id from saved order by id`;

/**
 * An import cannot start before the end of the transaction. Finds no row when an import started
 * after this comparison, or when a different comparison read the same page.
 */
const LOCK = `
  select from shopify_import
  where shop = $1 and run_id = $2 and next_attempt_at is null
    and price_position is not distinct from $3
  for update`;
const SAVE_POSITION = "update shopify_import set price_position = $2 where shop = $1";
const MARK_PRODUCTS = mark(
  "select $1, id, clock_timestamp() from unnest($2::text[]) as changed (id)",
);
const FORGET_OTHER_LISTS =
  "delete from shopify_fixed_price where shop = $1 and price_list_id <> all ($2)";

const START = { priceListId: "", after: null, variantId: "0" };
const NO_PRICES: Page<FixedPrice> = {
  nodes: [],
  pageInfo: { hasNextPage: false, endCursor: null },
};

const numberOf = ({ variant }: FixedPrice) => variant.id.split("/").at(-1) as string;

/**
 * Finds the products whose fixed market prices changed, for which Shopify sends no webhook and gives
 * no new time. A comparison reads some pages and saves its position, and the next one continues.
 */
export async function comparePrices(
  graphql: Graphql,
  pool: Pool,
  { shop, clientId, runId, storeId, plan, pricePosition }: PriceComparison,
  log: (message: string) => void,
): Promise<void> {
  const lists = plan.priceLists
    .filter(({ catalog }) => catalog.status === "ACTIVE")
    .map(({ id }) => id)
    .toSorted();
  let saved = pricePosition;
  let changedCount = 0;

  /** Saves one page and the next position. Gives false when this comparison must stop. */
  const savePage = (list: string, from: string, { nodes, pageInfo }: Page<FixedPrice>) =>
    inTransaction(pool, async (client) => {
      const { rowCount } = await client.query(LOCK, [shop, runId, saved]);
      if (rowCount === 0) return false;
      const last = nodes.at(-1);
      const to = pageInfo.hasNextPage && last ? numberOf(last) : null;
      const { rows } = await client.query<{ id: string }>(SAVE_PAGE, [
        shop,
        list,
        from,
        to,
        nodes.map(numberOf),
        nodes.map(({ variant }) => variant.product.id),
        nodes.map(({ price }) => price.amount),
        nodes.map(({ compareAtPrice }) => compareAtPrice?.amount ?? null),
      ]);
      let needsImport = saved?.needsImport ?? true;
      if (!needsImport) {
        changedCount += rows.length;
        // Without this, each part of a large change of the prices starts its own import.
        needsImport = changedCount > MANY_CHANGES;
        if (!needsImport) await client.query(MARK_PRODUCTS, [shop, rows.map(({ id }) => id)]);
      }
      const nextList = lists[lists.indexOf(list) + 1];
      const isEnd = !to && !nextList;
      if (isEnd) {
        await client.query(FORGET_OTHER_LISTS, [shop, lists]);
        if (needsImport) {
          log(`Store ${storeId} needs a new import, because its fixed prices are new or changed`);
          await queueImportAfter(client, runId, { shop, clientId });
        }
        needsImport = false;
      }
      saved = to
        ? { priceListId: list, after: pageInfo.endCursor, variantId: to, needsImport }
        : { ...START, priceListId: nextList ?? "", needsImport };
      await client.query(SAVE_POSITION, [shop, saved]);
      return !isEnd;
    });

  for (let page = 0; page < MAX_PAGES; page++) {
    const position = saved ?? START;
    const list = lists.find((id) => id >= position.priceListId) ?? lists[0];
    if (!list) return;
    // The list of the position can be gone.
    const { after, variantId } = list === position.priceListId ? position : START;
    const { priceList } = await graphql<{ priceList: { prices: Page<FixedPrice> } | null }>(
      PRICES,
      { id: list, after },
    );
    if (!(await savePage(list, variantId, priceList?.prices ?? NO_PRICES))) return;
  }
}
