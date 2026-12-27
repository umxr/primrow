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
  /** The caller must have the consent of the shopper. Throws an UnknownStoreError without a store. */
  save(storeId: StoreId, visit: Visit, events: ShopperEvent[]): Promise<void>;
  /** Deletes the events that are older than `EVENT_DAYS`. */
  forgetOld(): Promise<void>;
}

export const EVENT_DAYS = 90;
/** A deletion with more events would hold its locks for a long time. */
const MAX_DELETED = 10_000;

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
    case "order":
      return event.products.map(({ product, quantity, amount }, line) => ({
        ...{ id, line, type, product_id: product, quantity, amount, currency: event.currency },
      }));
  }
}

const COLUMNS =
  "id, line, type, text, locale, total, partial, search_id, position, product_id, quantity, amount, currency";

export const createEvents = (pool: Pool): Events => ({
  async save(storeId, { session, market }, events) {
    try {
      await pool.query(
        `insert into event (store_id, session, market_id, ${COLUMNS})
         select $1, $2, $3, ${COLUMNS} from jsonb_populate_recordset(null::event, $4)
         on conflict do nothing`,
        [storeId, session, market, JSON.stringify(events.flatMap(linesOf))],
      );
    } catch (error) {
      const isWithoutStore = (error as { code?: string }).code === "23503";
      if (!isWithoutStore) throw error;
      throw new UnknownStoreError(`Store ${storeId} does not exist`);
    }
  },

  async forgetOld() {
    for (let deleted = MAX_DELETED; deleted === MAX_DELETED; ) {
      const { rowCount } = await pool.query(
        `delete from event where ctid = any(array(
           select ctid from event where at < now() - interval '${EVENT_DAYS} days'
           limit ${MAX_DELETED}
         ))`,
      );
      deleted = rowCount ?? 0;
    }
  },
});
