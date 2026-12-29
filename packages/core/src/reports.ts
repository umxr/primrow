import type { Pool } from "pg";
import { EVENT_DAYS, TODAY } from "./events.ts";
import { tryLock } from "./lock.ts";
import type { StoreId } from "./model.ts";

/** The number of searches. A search is one text in one visit. After midnight in UTC, it is a new one. */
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
  days: (SearchNumbers & {
    day: string;
    /** The store had its maximum number of events, so the numbers are too small. */
    incomplete: boolean;
  })[];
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
  /** Counts the new events, forgets old texts with few uses, and deletes the totals that are too old. */
  refresh(): Promise<void>;
}

export const TOTAL_MONTHS = 25;
/** A text with fewer uses can tell about one person, such as a name. */
export const RARE_USES = 5;

/**
 * For one store and one month, so that false searches cannot fill the disk. In 25 months, the lines
 * need 0.7 GB for usual texts and 7 GB for the longest ones. A report has 1000 texts at most, and they
 * all fit with one line for each day in 3 markets.
 */
export const MAX_OLD_LINES = 100_000;

/** A count of all stores needs some seconds. A longer one must not use the database without an end. */
const MAX_COUNT_TIME = "5min";

/**
 * Counts each day again from its events, so that a second run gives the same numbers. An order goes
 * to the last click on the same product in the same visit, and to the day of the search of this click.
 *
 * A program can send many thousands of events in one visit. A join of the clicks with the orders
 * would then need the square of this number, so "led" reads the actions one time in their order:
 * each click starts a new group, and the actions after it belong to it.
 */
const COUNT = `
  with action as (
    select *, count(*) filter (where type = 'click') over (
             partition by store_id, session, product_id order by at, type <> 'click', id, line
           ) as clicks
    from event where type <> 'search' and at >= $1::timestamp at time zone 'UTC'
  ), led as materialized (
    select store_id, type, currency, amount, first_value(search_id) over (
             partition by store_id, session, product_id, clicks order by at, type <> 'click', id, line
           ) as search_id
    from action where clicks > 0
  ), outcome as (
    select store_id, search_id, bool_or(type = 'cart') as carted, bool_or(type = 'order') as ordered
    from led group by 1, 2
  ), result as materialized (
    select event.store_id, id, (at at time zone 'UTC')::date as day, market_id,
           coalesce(text, '') as text, total, partial,
           -- One text counts one time in a visit. Without the text, each search is a different one.
           case when text is null then id else session end as visit,
           outcome.search_id is not null as clicked, carted, ordered
    from event left join outcome on (event.store_id, id) = (outcome.store_id, outcome.search_id)
    where type = 'search' and at >= $1::timestamp at time zone 'UTC'
  ), once as (
    select store_id, day, market_id, text, count(total) > 0 as searched,
           bool_or(total = 0) as without_results, bool_or(partial and total > 0) as partial,
           count(total) < count(*) as suggested,
           bool_or(clicked and total is not null) as clicked,
           bool_or(carted and total is not null) as carted,
           bool_or(ordered and total is not null) as ordered
    from result group by 1, 2, 3, 4, visit
  ), counted as (
    insert into search_total as old
      (store_id, day, market_id, text, searches, without_results, partial, suggestions, clicked, carted, ordered)
    select store_id, day, market_id, text, count(*) filter (where searched),
           count(*) filter (where without_results), count(*) filter (where partial),
           count(*) filter (where suggested), count(*) filter (where clicked),
           count(*) filter (where carted), count(*) filter (where ordered)
    from once group by 1, 2, 3, 4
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

/** The new days also tell if a text is rare. */
const RARE = `
  select store_id, text, '-infinity'::date as first, ${TODAY} - ${EVENT_DAYS + 1} as last
  from search_total where text <> ''
  group by 1, 2
  having sum(searches + suggestions) < ${RARE_USES} and min(day) < ${TODAY} - ${EVENT_DAYS}`;

/**
 * The least used texts of each month, from the line above the limit. Only complete months, so that a
 * text has all its numbers of a month or none of them.
 */
const LITTLE_USED = `
  select store_id, text, month as first, next_month - 1 as last
  from (
    select store_id, text, month, (month + interval '1 month')::date as next_month,
           sum(count(*)) over (partition by store_id, month order by sum(uses) desc, text collate "C") as lines
    from (
      select store_id, text, date_trunc('month', day::timestamp)::date as month,
             searches + suggestions as uses
      from search_total where text <> ''
      union all
      select store_id, text, date_trunc('month', day::timestamp)::date, 0
      from search_revenue where text <> ''
    ) line
    group by 1, 2, 3
  ) used
  where lines > ${MAX_OLD_LINES} and next_month <= ${TODAY} - ${EVENT_DAYS}`;

/**
 * Moves the numbers of these texts to the line without a text. This occurs when the events of a day
 * are away, because the days before have no new count.
 */
const forget = (texts: string) => `
  with selected as (${texts}), gone as (
    delete from search_total using selected
    where (search_total.store_id, search_total.text) = (selected.store_id, selected.text)
      and day between first and last
    returning search_total.*
  ), kept as (
    insert into search_total as old
      (store_id, day, market_id, text, searches, without_results, partial, suggestions, clicked, carted, ordered)
    select store_id, day, market_id, '', sum(searches), sum(without_results), sum(partial),
           sum(suggestions), sum(clicked), sum(carted), sum(ordered)
    from gone group by 1, 2, 3
    on conflict (store_id, day, market_id, text) do update set
      (searches, without_results, partial, suggestions, clicked, carted, ordered) =
        (old.searches + excluded.searches, old.without_results + excluded.without_results,
         old.partial + excluded.partial, old.suggestions + excluded.suggestions,
         old.clicked + excluded.clicked, old.carted + excluded.carted,
         old.ordered + excluded.ordered)
  )
  insert into search_revenue as old (store_id, day, market_id, text, currency, amount)
  select store_id, day, market_id, '', currency, sum(amount)
  from gone join search_revenue using (store_id, day, market_id, text)
  group by 1, 2, 3, 5
  on conflict (store_id, day, market_id, text, currency)
    do update set amount = old.amount + excluded.amount`;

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
      pool.query<Row<"day"> & { incomplete: boolean }>(
        `select to_char(one.day, 'YYYY-MM-DD') as day, ${NUMBERS},
                exists(select from event_day as full_day
                       where store_id = $1 and full_day.day = one.day and is_full) as incomplete
         from generate_series($2::timestamp, $3::timestamp, interval '1 day') as one (day)
         left join search_total on search_total.day = one.day and ${SELECTED.replace("day between", "search_total.day between")}
         group by one.day order by one.day`,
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
    // Two servers would write the same lines in a different order. A deletion of a store has this lock too.
    const lock = await tryLock(pool, "report", "all");
    if (!lock) return;
    try {
      // After an error, the release closes the connection, and this also ends the transaction.
      await lock.client.query(`begin; set local statement_timeout = '${MAX_COUNT_TIME}'`);
      // A visit can go past midnight, so the day before the last one can also have new actions. The
      // server deletes the oldest events during a day, and a new count of this day would be too small.
      const { rows } = await lock.client.query<{ day: string; isNewDay: boolean | null }>(
        `select to_char(greatest(max(day) - 1, ${TODAY} - ${EVENT_DAYS - 2}), 'YYYY-MM-DD') as day,
                max(day) < ${TODAY} as "isNewDay"
         from search_total`,
      );
      await lock.client.query(COUNT, [rows[0]?.day]);
      for (const table of ["search_total", "event_day"]) {
        await lock.client.query(
          `delete from ${table} where day < ${TODAY} - interval '${TOTAL_MONTHS} months'`,
        );
      }
      // This reads all totals, and a text gets old only at midnight.
      if (rows[0]?.isNewDay) {
        await lock.client.query(forget(RARE));
        await lock.client.query(forget(LITTLE_USED));
      }
      await lock.client.query("commit");
    } finally {
      await lock.release();
    }
  },
});
