import type { Pool } from "pg";
import type { Locale, StoreId } from "./model.ts";
import { lockStore, StaleVersionError } from "./rule-sets.ts";
import { inTransaction } from "./transaction.ts";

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

export interface SavedFilters {
  /** 0 when the merchant saved nothing. */
  version: number;
  /** In the order of the merchant. */
  filters: StoreFilter[];
}

export interface StoreFilters {
  read(storeId: StoreId): Promise<SavedFilters>;
  /**
   * Replaces all filters. `basedOn` is the version that the merchant changed. Throws a
   * StaleVersionError when it is not the last one, and an UnknownStoreError without a store.
   */
  save(storeId: StoreId, filters: StoreFilter[], basedOn?: number): Promise<SavedFilters>;
}

export function createStoreFilters(pool: Pool): StoreFilters {
  return {
    async read(storeId) {
      const { rows } = await pool.query<SavedFilters>(
        "select version, filters from store_filters where store_id = $1",
        [storeId],
      );
      return rows[0] ?? { version: 0, filters: [] };
    },

    save: (storeId, filters, basedOn) =>
      inTransaction(pool, async (client) => {
        await lockStore(client, storeId);
        const { rows } = await client.query<{ version: number }>(
          "select version from store_filters where store_id = $1",
          [storeId],
        );
        const last = rows[0]?.version ?? 0;
        if (basedOn !== undefined && basedOn !== last) {
          throw new StaleVersionError(`The filters have version ${last}`);
        }
        const version = last + 1;
        await client.query(
          `insert into store_filters (store_id, filters, version) values ($1, $2, $3)
           on conflict (store_id) do update set
             filters = excluded.filters, version = excluded.version, saved_at = excluded.saved_at`,
          [storeId, JSON.stringify(filters), version],
        );
        return { version, filters };
      }),
  };
}
