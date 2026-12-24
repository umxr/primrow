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
      const { rows } = await pool.query<{
        id: string;
        countries: string[];
        isRemoved: boolean;
        fallback: string | null;
      }>(
        // The last market with a country wins. The most specific one is last: "Germany" and not
        // "Europe". But a market without all its products is before all others, and a removed one is
        // only for the shoppers whose new market is not complete.
        `with market_state as (
           select market.*, complete_at < coalesce(
             (select min(revision) from product_change where store_id = $1), complete_at + 1
           ) is true as is_complete
           from market where store_id = $1
         )
         select market_state.id, countries, is_removed as "isRemoved",
           fallback_country as fallback
         from market_state join store on store.id = store_id
         where is_complete or not is_removed
         order by is_complete and not is_removed, is_complete, cardinality(countries) desc,
           market_state.id collate "C" desc`,
        [storeId],
      );
      const current = new Set(
        rows.flatMap(({ countries, isRemoved }) => (isRemoved ? [] : countries)),
      );
      const byCountry = new Map(
        rows.flatMap(({ id, countries }) =>
          countries.filter((code) => current.has(code)).map((code) => [code, id]),
        ),
      );
      const fallback = byCountry.get(rows[0]?.fallback ?? "");
      return { byCountry, ...(fallback !== undefined && { fallback }) };
    },
  };
}
