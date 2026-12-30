import { DatabaseError, type Pool } from "pg";
import type { StoreId } from "./model.ts";
import { type PlanWithSearches, readPlan } from "./plans.ts";

/** What a shopper gets: a page of a search, a page of a collection, or suggestions for a text. */
export type Use = "searches" | "collections" | "suggestions";
type Counts = Record<Use, number>;

export interface StoreUsage {
  /** The products of the store now. */
  products: number;
  /** The newest month is first. A month without a use is not in the list. The months are in UTC. */
  months: (Counts & { month: string })[];
  /** Absent for a store without a maximum. */
  plan?: PlanWithSearches;
}

/** How much each store uses Primrow, for the plans. It counts all shoppers, and keeps only numbers. */
export interface Usage {
  /** Counts only in the memory, so a search does not wait for the database. */
  count(storeId: StoreId, use: Use): void;
  /**
   * Adds the counts to the ones of the other servers. A count can get lost with the connection or the
   * server, but it never counts two times, because a merchant must not pay for our fault.
   */
  save(): Promise<void>;
  read(storeId: StoreId): Promise<StoreUsage>;
}

const MONTHS = 12;

/**
 * A deletion of a store can need a long time, and the other stores do not wait for it. The result has
 * the stores that this skipped. A deleted store is not in the result.
 */
const SAVE = `
  with new as (
    select * from jsonb_to_recordset($1) as (
      store_id uuid, month date, searches bigint, collections bigint, suggestions bigint
    )
  ), locked as materialized (
    select id from store where id in (select store_id from new) for key share skip locked
  ), saved as (
    insert into store_usage as old (store_id, month, searches, collections, suggestions)
    select store_id, month, searches, collections, suggestions
    from new join locked on id = store_id
    -- Two servers that save at the same time must not wait for each other.
    order by store_id, month
    on conflict (store_id, month) do update
      set (searches, collections, suggestions) = (
        old.searches + excluded.searches,
        old.collections + excluded.collections,
        old.suggestions + excluded.suggestions
      )
  )
  select id from store
  where id in (select store_id from new) and id not in (select id from locked)`;

/** The database undid the statement. After a lost connection or a stop, nobody knows this. */
const isRefused = (error: unknown) => error instanceof DatabaseError && error.severity === "ERROR";

type Line = Counts & { store_id: StoreId; month: string };

export function createUsage(pool: Pool): Usage {
  let lines = new Map<string, Line>();

  function add({ store_id, month, ...counts }: Line) {
    const key = `${store_id} ${month}`;
    const line = lines.get(key);
    if (!line) return void lines.set(key, { store_id, month, ...counts });
    line.searches += counts.searches;
    line.collections += counts.collections;
    line.suggestions += counts.suggestions;
  }

  return {
    count(storeId, use) {
      const month = `${new Date().toISOString().slice(0, 7)}-01`;
      add({ store_id: storeId, month, searches: 0, collections: 0, suggestions: 0, [use]: 1 });
    },
    async save() {
      if (lines.size === 0) return;
      const client = await pool.connect();
      // Without a listener, a lost connection stops the process. The statement also rejects.
      const ignore = () => {};
      client.on("error", ignore);
      const sent = lines;
      lines = new Map();
      let isGood = false;
      try {
        const { rows } = await client.query<{ id: StoreId }>(SAVE, [
          JSON.stringify([...sent.values()]),
        ]);
        const skipped = new Set(rows.map(({ id }) => id));
        for (const line of sent.values()) if (skipped.has(line.store_id)) add(line);
        isGood = true;
      } catch (error) {
        if (isRefused(error)) for (const line of sent.values()) add(line);
        throw error;
      } finally {
        client.off("error", ignore);
        client.release(!isGood);
      }
    },
    async read(storeId) {
      const [products, months, plan] = await Promise.all([
        pool.query<{ count: number }>(
          "select count(*)::int as count from product where store_id = $1",
          [storeId],
        ),
        // The driver gives a bigint as text. A float has each whole number up to 9 * 10^15.
        pool.query<StoreUsage["months"][number]>(
          `select to_char(month, 'YYYY-MM') as month, searches::float,
                  collections::float, suggestions::float
           from store_usage where store_id = $1 order by store_usage.month desc limit ${MONTHS}`,
          [storeId],
        ),
        readPlan(pool, storeId),
      ]);
      return {
        products: products.rows[0]?.count ?? 0,
        months: months.rows,
        ...(plan && { plan }),
      };
    },
  };
}
