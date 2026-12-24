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

interface Row {
  id: string;
  countries: string[];
  isRemoved: boolean;
  isComplete: boolean;
  fallback: string | null;
  oldFallback: string | null;
}

/**
 * The most specific market with a country has its shoppers: "Germany" and not "Europe". But a market
 * gets no new shoppers before it is complete.
 */
function chooseMarkets(rows: Row[]): StoreMarkets {
  // The last market with a country wins.
  const byCountryIn = (some: Row[]) =>
    new Map(some.flatMap(({ id, countries }) => countries.map((code) => [code, id])));
  const present = rows.filter(({ isRemoved }) => !isRemoved);
  const all = byCountryIn(present);
  const complete = byCountryIn(present.filter(({ isComplete }) => isComplete));
  const removed = rows.filter(({ isRemoved }) => isRemoved);
  const completeRemoved = byCountryIn(removed.filter(({ isComplete }) => isComplete));
  // An import moves the products of a removed market to the new one.
  const moved = byCountryIn(removed);
  const findFull = (code: string) => {
    const isReplaced = all.has(code) && moved.has(code);
    return (
      complete.get(code) ?? (isReplaced ? (completeRemoved.get(code) ?? all.get(code)) : undefined)
    );
  };

  const { fallback, oldFallback } = rows[0] ?? {};
  const hasFallback = fallback && all.has(fallback);
  const old = oldFallback ?? "";
  // The first import has no complete market, and a part of the products is then better than none.
  const forOthers = hasFallback
    ? (findFull(fallback) ?? complete.get(old) ?? completeRemoved.get(old))
    : undefined;
  const byCountry = new Map(
    [...all].map(([code, id]) => [code, findFull(code) ?? forOthers ?? id]),
  );
  const chosen = forOthers ?? (hasFallback ? all.get(fallback) : undefined);
  return { byCountry, ...(chosen !== undefined && { fallback: chosen }) };
}

export function createMarkets(pool: Pool): Markets {
  return {
    async read(storeId) {
      const { rows } = await pool.query<Row>(
        `select market.id, countries, is_removed as "isRemoved",
           (complete_at < coalesce(
             (select min(revision) from product_change where store_id = $1), complete_at + 1
           )) is true as "isComplete",
           fallback_country as fallback, old_fallback_country as "oldFallback"
         from market join store on store.id = store_id
         where store_id = $1
         order by cardinality(countries) desc, market.id collate "C" desc`,
        [storeId],
      );
      return chooseMarkets(rows);
    },
  };
}
