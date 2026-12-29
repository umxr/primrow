import type { Pool } from "pg";
import { MAX_DELETED } from "./events.ts";
import type { StoreId } from "./model.ts";
import { firstDayOf } from "./reports.ts";

/** One day of one store that has events in the database. */
interface KeptDay {
  storeId: StoreId;
  day: string;
  events: number;
  /** The reports have the day, and no count reads its events again. */
  isDone: boolean;
}

/**
 * The oldest day comes first. A count of all events would read all of them, so this uses the numbers
 * that the server makes when it saves.
 */
const KEPT_DAYS = `
  select store.id as "storeId", to_char(kept.day, 'YYYY-MM-DD') as day, saved::float as events,
         kept.day < first.day::date as "isDone"
  from store
  cross join lateral (
    select (at at time zone 'UTC')::date as day from event where store_id = store.id order by at limit 1
  ) oldest
  cross join lateral (${firstDayOf("store.id")}) first
  join event_day kept on kept.store_id = store.id and kept.day >= oldest.day
  order by day`;

/**
 * Selects the days to delete, and gives the last one of each store. The store with the most events
 * loses its oldest day first, so the false events of one store do not remove the events of the others.
 */
export function selectDays(days: KeptDay[], maxEvents: number) {
  const stores = new Map<StoreId, { events: number; done: KeptDay[] }>();
  let total = 0;
  for (const day of days) {
    const store = stores.get(day.storeId) ?? { events: 0, done: [] };
    stores.set(day.storeId, store);
    store.events += day.events;
    total += day.events;
    if (day.isDone) store.done.push(day);
  }
  const lastDays = new Map<StoreId, string>();
  while (total > maxEvents) {
    let largest: { events: number; done: KeptDay[] } | undefined;
    for (const store of stores.values()) {
      if (store.done.length > 0 && store.events > (largest?.events ?? -1)) largest = store;
    }
    const oldest = largest?.done.shift();
    if (!largest || !oldest) break;
    largest.events -= oldest.events;
    total -= oldest.events;
    lastDays.set(oldest.storeId, oldest.day);
  }
  return { lastDays, total };
}

/**
 * Deletes the oldest events when all stores together have more than `maxEvents`. The reports have their
 * own totals, so they stay the same. The events of the last days stay, because a count needs them.
 */
export async function limitKeptEvents(
  pool: Pool,
  maxEvents: number,
  log: (message: string) => void,
): Promise<void> {
  const { rows } = await pool.query<KeptDay>(KEPT_DAYS);
  const { lastDays, total } = selectDays(rows, maxEvents);
  for (const [storeId, day] of lastDays) {
    // The deletion of a store can lock the same events in a different order. The next run gets them.
    for (let deleted = MAX_DELETED; deleted === MAX_DELETED; ) {
      const { rowCount } = await pool.query(
        `delete from event where ctid = any(array(
           select ctid from event
           where store_id = $1 and at < ($2::date + 1)::timestamp at time zone 'UTC'
           limit ${MAX_DELETED} for update skip locked
         ))`,
        [storeId, day],
      );
      deleted = rowCount ?? 0;
    }
  }
  if (total > maxEvents) {
    log(
      `The server keeps ${total} events, and MAX_KEPT_EVENTS is ${maxEvents}. The reports still need all of them.`,
    );
  }
}
