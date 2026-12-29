import type { Pool } from "pg";
import { type Locale, type StoreId, UnknownStoreError } from "./model.ts";

/** The ID is random. With the same ID, a second attempt does not count two times. */
export type ShopperEvent = { id: string } & (
  | {
      type: "search";
      text: string;
      locale: Locale;
      /** The products on all pages. Absent when the shopper opened a suggestion. */
      total?: number | undefined;
      /** The products have only some of the words. */
      partial?: boolean | undefined;
    }
  /** The shopper opened a product of a search. The first product has the position 1. */
  | { type: "click"; search: string; product: string; position: number }
  | { type: "cart"; product: string; quantity: number }
  /** The amount is for all pieces of the product. */
  | {
      type: "order";
      currency: string;
      products: { product: string; quantity: number; amount: string }[];
    }
);

export interface Visit {
  /** A random ID that ends with the visit. */
  session: string;
  market: string;
}

export interface Events {
  /**
   * The caller must have the consent of the shopper. Gives 0, or the number of seconds until the next
   * day when the store has its maximum number of events. It then keeps none of these events. Throws an
   * UnknownStoreError without a store.
   */
  save(storeId: StoreId, visit: Visit, events: ShopperEvent[]): Promise<number>;
  /** Deletes the events that are older than `EVENT_DAYS`. */
  forgetOld(): Promise<void>;
}

export const EVENT_DAYS = 90;
/** The day in UTC, also when the database has a different time zone. */
export const TODAY = "(now() at time zone 'UTC')::date";
/** A deletion with more events would hold its locks for a long time. */
export const MAX_DELETED = 10_000;

/** A telephone number has 7 digits or more, of each script, with some signs between them. */
const LONG_NUMBER = /\p{Nd}(?:[\s\p{P}\p{S}]*\p{Nd}){6}/u;
/** Characters that nobody sees, and signs on top of a digit. */
const INVISIBLE = /[\p{Cf}\p{M}]/gu;
/**
 * Tells if a text can contain personal data. A long number that a product has is a barcode. In a
 * partial answer, the products can have only the other words.
 */
function canBePersonal(text: string, isFound: boolean) {
  // A keyboard for Japanese can write a wide "＠".
  const plain = text.normalize("NFKC").replace(INVISIBLE, "");
  return plain.includes("@") || (!isFound && LONG_NUMBER.test(plain));
}

/**
 * The totals have one line for each currency, so a false name must not make a new line. The last three
 * are in use, but not in the list of Node.
 */
const CURRENCIES = new Set([...Intl.supportedValuesOf("currency"), "JEP", "KID", "VED"]);
/** The code of ISO 4217 for no currency. The order and its amount stay, and a person sees "¤20.00". */
const UNKNOWN_CURRENCY = "XXX";

/** Gives the lines of the table. The database gives each one its time. */
function linesOf(event: ShopperEvent): object[] {
  const { id, type } = event;
  switch (type) {
    case "search": {
      const { text, locale, total, partial } = event;
      const isFound = Boolean(total) && !partial;
      const plain = text.trim().replace(/\s+/g, " ").toLowerCase();
      const isPersonal = canBePersonal(plain, isFound);
      return [{ id, line: 0, type, ...(!isPersonal && { text: plain }), locale, total, partial }];
    }
    case "click": {
      const { search, product, position } = event;
      return [{ id, line: 0, type, search_id: search, product_id: product, position }];
    }
    case "cart":
      return [{ id, line: 0, type, product_id: event.product, quantity: event.quantity }];
    case "order": {
      const currency = CURRENCIES.has(event.currency) ? event.currency : UNKNOWN_CURRENCY;
      return event.products.map(({ product, quantity, amount }, line) => ({
        ...{ id, line, type, product_id: product, quantity, amount, currency },
      }));
    }
  }
}

const COLUMNS =
  "id, line, type, text, locale, total, partial, search_id, position, product_id, quantity, amount, currency";

/**
 * Counts only the new events, so a second attempt costs nothing. Requests at the same time do not see
 * the events of each other. Each connection can thus go above the limit by one request, and the
 * requests of a store do not wait for each other before they save.
 *
 * A deletion of the store locks the store first and then its other lines. This uses the same order,
 * because PostgreSQL stops one of two transactions that wait for each other.
 */
const SAVE = `
  with locked as materialized (
    select from store where id = $1 for key share
  ), today as (
    select ${TODAY} as day,
           coalesce((select saved from event_day where store_id = $1 and day = ${TODAY}), 0)
             + jsonb_array_length($4) <= $5 as fits
    from locked
  ), new as (
    insert into event (store_id, session, market_id, ${COLUMNS})
    select $1, $2, $3, ${COLUMNS} from today, jsonb_populate_recordset(null::event, $4) where fits
    on conflict do nothing returning 1
  ), counted as (
    insert into event_day as old (store_id, day, saved, is_full)
    select $1, day, (select count(*) from new), not fits from today
    on conflict (store_id, day) do update
      set (saved, is_full) = (old.saved + excluded.saved, old.is_full or excluded.is_full)
  )
  select case when fits then 0
              else extract(epoch from (day + 1)::timestamp at time zone 'UTC' - now())::float
         end as "waitS"
  from today`;

/** Gives the stores that lost events today or yesterday, because they had their maximum number. */
export async function findFullStores(pool: Pool): Promise<Set<StoreId>> {
  const { rows } = await pool.query<{ id: StoreId }>(
    `select distinct store_id as id from event_day where is_full and day >= ${TODAY} - 1`,
  );
  return new Set(rows.map(({ id }) => id));
}

/** The maximum is for one store and one day in UTC. */
export function createEvents(pool: Pool, maxPerDay: number): Events {
  /** When the next day of a full store starts. Until then, its events do not use the database. */
  const fullUntil = new Map<StoreId, number>();
  return {
    async save(storeId, { session, market }, events) {
      const knownWaitMs = (fullUntil.get(storeId) ?? 0) - performance.now();
      if (knownWaitMs > 0) return knownWaitMs / 1000;
      const { rows } = await pool.query<{ waitS: number }>(SAVE, [
        ...[storeId, session, market, JSON.stringify(events.flatMap(linesOf)), maxPerDay],
      ]);
      if (!rows[0]) throw new UnknownStoreError(`Store ${storeId} does not exist`);
      const { waitS } = rows[0];
      if (waitS > 0) fullUntil.set(storeId, performance.now() + waitS * 1000);
      return waitS;
    },

    async forgetOld() {
      // The deletion of a store can lock the same events in a different order. The next run gets them.
      for (let deleted = MAX_DELETED; deleted === MAX_DELETED; ) {
        const { rowCount } = await pool.query(
          `delete from event where ctid = any(array(
           select ctid from event where at < now() - interval '${EVENT_DAYS} days'
           limit ${MAX_DELETED} for update skip locked
         ))`,
        );
        deleted = rowCount ?? 0;
      }
    },
  };
}
