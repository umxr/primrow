import type { Pool } from "pg";
import type { StoreId } from "./model.ts";

/** Finds the market of a shopper. */
export interface StoreMarkets {
  /** The key is the code of the country, and the value is the ID of the market. */
  byCountry: ReadonlyMap<string, string>;
  /** The market of all other countries. Absent when the store has none. */
  fallback?: string;
}

export interface Markets {
  read(storeId: StoreId): Promise<StoreMarkets>;
}

export function createMarkets(pool: Pool): Markets {
  return {
    async read(storeId) {
      const { rows } = await pool.query<{ id: string; countries: string[]; isFallback: boolean }>(
        // During an import, a market that the merchant removed can still have an old country. The last
        // one that the import saved is correct.
        `select id, countries, is_fallback as "isFallback" from market
         where store_id = $1 order by saved_at, id`,
        [storeId],
      );
      const fallback = rows.findLast(({ isFallback }) => isFallback)?.id;
      return {
        byCountry: new Map(
          rows.flatMap(({ id, countries }) => countries.map((code) => [code, id])),
        ),
        ...(fallback !== undefined && { fallback }),
      };
    },
  };
}
