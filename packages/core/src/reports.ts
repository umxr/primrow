import type { Pool } from "pg";
import { EVENT_DAYS } from "./events.ts";
import { tryLock } from "./lock.ts";
import type { StoreId } from "./model.ts";

/** The number of searches. A search is one text in one visit. */
export interface SearchNumbers {
  searches: number;
  withoutResults: number;
  /** The products had only some of the words. */
  partial: number;
  /** The suggestions that a shopper opened. They are not in the numbers above and below. */
  suggestions: number;
  /** The searches from which a shopper opened a product, added it to the cart, and ordered it. */
  clicked: number;
  carted: number;
  ordered: number;
  /** For the products of a search or a suggestion. */
  revenue: { currency: string; amount: string }[];
}
export interface SearchReport {
  total: SearchNumbers;
  /** Each day, also one without a search. */
  days: (SearchNumbers & { day: string })[];
  texts: (SearchNumbers & { text: string })[];
}
export interface ReportOptions {
  /** The first and the last day, in UTC. */
  from: string;
  to: string;
  market?: string | undefined;
  only?: "withoutResults" | undefined;
  limit: number;
}

export interface Reports {
  read(storeId: StoreId, options: ReportOptions): Promise<SearchReport>;
  /** Counts the new events, and deletes the totals that are too old. */
  refresh(): Promise<void>;
}

export const TOTAL_MONTHS = 25;

/**
 * Counts each day again from its events, so that a second run gives the same numbers. An order goes
 * to the last click on the same product in the same visit, and to the day of the search of this click.
 */
const COUNT = `
  with searched as materialized (
    select store_id, id, (at at time zone 'UTC')::date as day, market_id, coalesce(text, '') as text,
           total, partial
    from event where type = 'search' and at >= $1::date at time zone 'UTC'
  ), action as materialized (
    select store_id, id, line, session, type, product_id, search_id, currency, amount, at
    from event where type <> 'search' and at >= $1::date at time zone 'UTC'
  ), led as materialized (
    select distinct on (later.store_id, later.id, later.line)
           later.store_id, click.search_id, later.type, later.currency, later.amount
    from action later join action click using (store_id, session, product_id)
    where later.type in ('cart', 'order') and click.type = 'click' and click.at <= later.at
    order by later.store_id, later.id, later.line, click.at desc
  ), outcome as (
    select store_id, search_id, bool_or(type = 'click') as clicked, bool_or(type = 'cart') as carted,
           bool_or(type = 'order') as ordered
    from (
      select store_id, search_id, type from action where type = 'click'
      union all select store_id, search_id, type from led
    ) as step group by 1, 2
  ), result as materialized (
    select searched.*, clicked, carted, ordered
    from searched
    left join outcome on (searched.store_id, searched.id) = (outcome.store_id, outcome.search_id)
  ), counted as (
    insert into search_total as old
      (store_id, day, market_id, text, searches, without_results, partial, suggestions, clicked, carted, ordered)
    select store_id, day, market_id, text, count(total), count(*) filter (where total = 0),
           count(total) filter (where partial and total > 0), count(*) - count(total),
           count(total) filter (where clicked), count(total) filter (where carted),
           count(total) filter (where ordered)
    from result group by 1, 2, 3, 4
    on conflict (store_id, day, market_id, text) do update set
      (searches, without_results, partial, suggestions, clicked, carted, ordered) =
        (excluded.searches, excluded.without_results, excluded.partial, excluded.suggestions,
         excluded.clicked, excluded.carted, excluded.ordered)
    where old is distinct from excluded
  )
  insert into search_revenue as old (store_id, day, market_id, text, currency, amount)
  select result.store_id, day, market_id, text, led.currency, sum(led.amount)
  from led join result on (led.store_id, led.search_id) = (result.store_id, result.id)
  where led.type = 'order'
  group by 1, 2, 3, 4, 5
  on conflict (store_id, day, market_id, text, currency) do update set amount = excluded.amount
  where old.amount <> excluded.amount`;

const NUMBERS = `
  coalesce(sum(searches), 0)::int as searches,
  coalesce(sum(without_results), 0)::int as "withoutResults",
  coalesce(sum(partial), 0)::int as partial,
  coalesce(sum(suggestions), 0)::int as suggestions,
  coalesce(sum(clicked), 0)::int as clicked,
  coalesce(sum(carted), 0)::int as carted,
  coalesce(sum(ordered), 0)::int as ordered`;
const SELECTED = "store_id = $1 and day between $2 and $3 and ($4::text is null or market_id = $4)";

type Row<Name extends string> = Omit<SearchNumbers, "revenue"> & Record<Name, string>;

export const createReports = (pool: Pool): Reports => ({
  async read(storeId, { from, to, market, only, limit }) {
    const place = [storeId, from, to, market ?? null];
    const order = only ? "sum(without_results)" : "sum(searches)";
    const [days, texts] = await Promise.all([
      pool.query<Row<"day">>(
        `select to_char(one.day, 'YYYY-MM-DD') as day, ${NUMBERS}
         from generate_series($2::date, $3::date, interval '1 day') as one (day)
         left join search_total on search_total.day = one.day and ${SELECTED.replace("day between", "search_total.day between")}
         group by 1 order by 1`,
        place,
      ),
      pool.query<Row<"text">>(
        `select text, ${NUMBERS} from search_total where ${SELECTED} and text <> ''
         group by text ${only ? "having sum(without_results) > 0" : ""}
         order by ${order} desc, sum(suggestions) desc, text limit $5`,
        [...place, limit],
      ),
    ]);
    const { rows: revenue } = await pool.query<{
      day: string | null;
      text: string | null;
      currency: string;
      amount: string;
    }>(
      `select to_char(day, 'YYYY-MM-DD') as day, null as text, currency, sum(amount) as amount
       from search_revenue where ${SELECTED} group by day, currency
       union all
       select null, text, currency, sum(amount)
       from search_revenue where ${SELECTED} and text = any($5) group by text, currency
       union all
       select null, null, currency, sum(amount) from search_revenue where ${SELECTED} group by currency
       order by currency`,
      [...place, texts.rows.map(({ text }) => text)],
    );
    const revenueOf = (day: string | null, text: string | null) =>
      revenue
        .filter((one) => one.day === day && one.text === text)
        .map(({ currency, amount }) => ({ currency, amount }));
    const sum = (name: Exclude<keyof SearchNumbers, "revenue">) =>
      days.rows.reduce((all, day) => all + day[name], 0);
    return {
      total: {
        searches: sum("searches"),
        withoutResults: sum("withoutResults"),
        partial: sum("partial"),
        suggestions: sum("suggestions"),
        clicked: sum("clicked"),
        carted: sum("carted"),
        ordered: sum("ordered"),
        revenue: revenueOf(null, null),
      },
      days: days.rows.map((row) => ({ ...row, revenue: revenueOf(row.day, null) })),
      texts: texts.rows.map((row) => ({ ...row, revenue: revenueOf(null, row.text) })),
    };
  },

  async refresh() {
    // Two servers would write the same lines in a different order.
    const lock = await tryLock(pool, "report", "all");
    if (!lock) return;
    try {
      // A visit can go past midnight, so the day before the last one can also have new actions.
      const { rows } = await lock.client.query<{ day: string }>(
        `select to_char(
           coalesce(max(day), (now() at time zone 'UTC')::date - ${EVENT_DAYS}) - 1, 'YYYY-MM-DD'
         ) as day from search_total`,
      );
      await lock.client.query(COUNT, [rows[0]?.day]);
      await lock.client.query(
        `delete from search_total
         where day < (now() at time zone 'UTC')::date - interval '${TOTAL_MONTHS} months'`,
      );
    } finally {
      await lock.release();
    }
  },
});
