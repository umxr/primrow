import type { Pool } from "pg";
import { UnknownStoreError } from "./keys.ts";
import type { Locale, StoreId } from "./model.ts";

/** Values that a shopper sees as one value, for example "navy" and "sky" as "blue". */
export interface ValueGroup {
  /** The name of the group. A product with this value is also in the group. */
  value: string;
  /** The names in other languages. */
  labels?: Record<Locale, string> | undefined;
  values: string[];
}

/** One filter that the merchant selected for the storefront. */
export interface StoreFilter {
  /** The name in the API, such as "option.Color". */
  name: string;
  groups?: ValueGroup[] | undefined;
}

/** The filters have the order of the merchant. */
export interface StoreFilters {
  /** Gives an empty list for a store that saved nothing. */
  read(storeId: StoreId): Promise<StoreFilter[]>;
  /** Replaces all filters. Throws an UnknownStoreError without a store. */
  save(storeId: StoreId, filters: StoreFilter[]): Promise<void>;
}

export function createStoreFilters(pool: Pool): StoreFilters {
  return {
    async read(storeId) {
      const { rows } = await pool.query<{ filters: StoreFilter[] }>(
        "select filters from store_filters where store_id = $1",
        [storeId],
      );
      return rows[0]?.filters ?? [];
    },

    async save(storeId, filters) {
      const { rowCount } = await pool.query(
        `insert into store_filters (store_id, filters) select id, $2 from store where id = $1
         on conflict (store_id)
         do update set filters = excluded.filters, saved_at = excluded.saved_at`,
        [storeId, JSON.stringify(filters)],
      );
      if (rowCount === 0) throw new UnknownStoreError(`Store ${storeId} does not exist`);
    },
  };
}
