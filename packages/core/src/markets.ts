import type { Pool, PoolClient } from "pg";
import type { StoreId } from "./model.ts";

/** Finds the market of a shopper. */
export interface StoreMarkets {
  /** The key is the code of the country, and the value is the ID of the market. */
  byCountry: ReadonlyMap<string, string>;
  /** The market of all other countries. Absent when the store has none. */
  fallback?: string;
}

/** What a merchant sees of a market. */
export interface MarketSummary {
  id: string;
  currency: string;
  /** The codes of its countries, without the names. A more specific market can also have them. */
  countries: string[];
}

export interface Markets {
  read(storeId: StoreId): Promise<StoreMarkets>;
  /** The markets that the platform has now. The one for all other countries is first. */
  list(storeId: StoreId): Promise<MarketSummary[]>;
}

interface Row {
  id: string;
  currency: string;
  /** Null when the platform does not have the market now. */
  countries: string[] | null;
  /** An import saved all products of the market. */
  isSaved: boolean;
  /** The index also has them. */
  isComplete: boolean;
  fallback: string | null;
  old: { byCountry: Record<string, string>; fallback?: string } | null;
}

/** The most specific market with a country has its shoppers: "Germany" and not "Europe". */
function findIn(rows: Row[], fallback: string | null = null) {
  const countriesOf = ({ countries }: Row) => countries ?? [];
  const sorted = rows.toSorted(
    (a, b) => countriesOf(b).length - countriesOf(a).length || (a.id < b.id ? 1 : -1),
  );
  // The last market with a country wins.
  const byCountry = new Map(sorted.flatMap((row) => countriesOf(row).map((code) => [code, row])));
  return (code: string | null) => byCountry.get(code ?? "") ?? byCountry.get(fallback ?? "");
}

/**
 * A new market is empty until its import, and the import moves the products out of a removed one. A
 * country thus keeps the market that it had until its new market is complete.
 */
function chooseMarkets(rows: Row[]): StoreMarkets {
  const { fallback = null, old } = rows[0] ?? {};
  const byId = new Map(rows.map((row) => [row.id, row]));
  const findNew = findIn(rows, fallback);
  const findComplete = findIn(rows.filter(({ isComplete }) => isComplete));

  /** The code is null for the countries without a market. */
  const choose = (code: string | null) => {
    const next = findNew(code);
    if (!next) return undefined;
    const before = byId.get(old?.byCountry[code ?? ""] ?? old?.fallback ?? "");
    const full = [next, before, findComplete(code)].find((row) => row?.isComplete);
    if (full) return full.id;
    // Each of the others can have only a part of the products. The old market is longer in the index,
    // but the import moves the products out of a removed one.
    const isEmptied = next.isSaved && !before?.countries;
    return (isEmptied ? next : (before ?? next)).id;
  };
  const codes = [
    ...rows.flatMap(({ countries }) => countries ?? []),
    ...Object.keys(old?.byCountry ?? {}),
  ];
  const byCountry = new Map<string, string>();
  for (const code of codes) {
    const id = choose(code);
    if (id !== undefined) byCountry.set(code, id);
  }
  const others = choose(null);
  return { byCountry, ...(others !== undefined && { fallback: others }) };
}

async function readRows(client: Pool | PoolClient, storeId: StoreId) {
  const { rows } = await client.query<Row>(
    `select market.id, currency, countries, complete_at is not null as "isSaved",
       (complete_at < coalesce(
         (select min(coalesce(waiting_since, revision)) from product_change where store_id = $1),
         complete_at + 1
       )) is true as "isComplete",
       fallback_country as fallback, old_markets as old
     from market join store on store.id = store_id
     where store_id = $1
     order by market.id`,
    [storeId],
  );
  return rows;
}

export const readMarkets = async (client: Pool | PoolClient, storeId: StoreId) =>
  chooseMarkets(await readRows(client, storeId));

export const createMarkets = (pool: Pool): Markets => ({
  read: (storeId) => readMarkets(pool, storeId),

  async list(storeId) {
    const rows = await readRows(pool, storeId);
    const { fallback } = chooseMarkets(rows);
    // The shoppers can have a removed market until the import of the new one is complete.
    const used = rows.filter(({ id, countries }) => countries || id === fallback);
    return used
      .toSorted((a, b) => Number(b.id === fallback) - Number(a.id === fallback))
      .map(({ id, currency, countries }) => ({ id, currency, countries: countries ?? [] }));
  },
});
