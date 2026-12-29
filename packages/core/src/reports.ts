import type { Pool, PoolClient } from "pg";
import { EVENT_DAYS, TODAY } from "./events.ts";
import { tryLock, tryLockInTransaction } from "./lock.ts";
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
  /**
   * Counts the new events, and deletes the totals that are too old. Then it removes old texts with few
   * uses, for a limited time. The next run continues.
   */
  refresh(): Promise<void>;
}

export const TOTAL_MONTHS = 25;
/** A text with fewer uses can tell about one person, such as a name. */
export const RARE_USES = 5;

/**
 * The lines with a text for one store and one month, so that false searches cannot fill the disk. In 25
 * months, they need 0.7 GB for usual texts and 7 GB for the longest ones. A report has 1000 texts at
 * most. With numbers on each day, they need 31,000 lines for each market, and the same number again
 * when each of them also has revenue in one currency.
 */
export const MAX_OLD_LINES = 100_000;

/** A count of all stores needs some seconds. A longer one must not use the database without an end. */
const MAX_COUNT_TIME = "5min";
/** For each statement that removes old texts. One part needs some seconds. */
const MAX_CLEANING_TIME = "2min";
/** After this time, the next count is more important than the old texts. */
const CLEANING_MS = 60_000;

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

/** The last day whose events are away in full. The days before have no new count. */
const LAST_OLD_DAY = `${TODAY} - ${EVENT_DAYS + 1}`;

/**
 * The texts to remove, for this connection. The least important ones are in part 0. A run that stops
 * thus leaves the others in the same sequence, and the next one selects the same texts.
 */
const LIST = `
  drop table if exists pg_temp.old_text;
  create temporary table old_text (part int not null, text text collate "C" not null)`;

/** For the store $1. All days tell if a text is rare, but only the old ones go. */
const LIST_RARE = `
  insert into old_text
  select div(sum(lines) over (order by text collate "C") - 1, $2), text
  from (
    select text, count(*) filter (where day <= ${LAST_OLD_DAY}) as lines
    from search_total where store_id = $1 and text <> ''
    group by 1
    having sum(searches + suggestions) < ${RARE_USES} and min(day) <= ${LAST_OLD_DAY}
  ) rare`;

/** The lines with a text of the store $1 between two days. */
const linesBetween = (first: string, last: string) => `
  select day, text, searches + suggestions as uses
  from search_total where store_id = $1 and day between ${first} and ${last} and text <> ''
  union all
  select day, text, 0
  from search_revenue where store_id = $1 and day between ${first} and ${last} and text <> ''`;

/** Only complete months, so that a text has all its numbers of a month or none of them. */
const FULL_MONTHS = `
  select to_char(month, 'YYYY-MM-DD') as month
  from (
    select date_trunc('month', day::timestamp)::date as month
    from (${linesBetween("'-infinity'", LAST_OLD_DAY)}) line
  ) one
  group by one.month
  having count(*) > $2 and (one.month + interval '1 month')::date <= ${TODAY} - ${EVENT_DAYS}
  order by one.month`;

const lastDayOf = (month: string) => `(${month}::date + interval '1 month')::date - 1`;

/**
 * The texts of the store $1 in the month $2, from the line above the limit $3. A program can make many
 * thousands of lines for one text, one for each currency. Such a text must not push out all others, so
 * it goes first.
 */
const LIST_LITTLE_USED = `
  insert into old_text
  select div(sum(lines) over () - until, $3), text
  from (
    select text, lines,
           sum(lines) over (order by lines > $3 / 10, uses desc, text collate "C") as until
    from (
      select text, count(*) as lines, sum(uses) as uses
      from (${linesBetween("$2", lastDayOf("$2"))}) line group by 1
    ) used
  ) ranked
  where until > $3`;

/** Moves the numbers of one part, between two days, to the line without a text. */
const MOVE = `
  with gone as (
    delete from search_total using old_text
    where store_id = $1 and day between $2 and $3 and part = $4
      and search_total.text = old_text.text collate "C"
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

/** The rare texts of a store, or the little used ones of one of its months. */
interface OldTexts {
  storeId: StoreId;
  /** The first day. */
  month?: string;
}

/**
 * Moves the numbers of old texts to the line without a text. One transaction has one part, so that the
 * work of a large month is not lost, and the deletion of a store does not wait for long.
 */
function createCleaning(pool: Pool, maxLines: number, log: (message: string) => void) {
  let work: OldTexts[] = [];
  let listedOn: string | undefined;

  /** After an error, the connection closes. This also ends the transaction and removes the list. */
  async function withClient<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    const ignore = () => {};
    client.on("error", ignore);
    let isGood = false;
    try {
      const result = await run(client);
      isGood = true;
      return result;
    } finally {
      client.off("error", ignore);
      client.release(!isGood);
    }
  }
  const begin = (client: PoolClient) =>
    client.query(`begin; set local statement_timeout = '${MAX_CLEANING_TIME}'`);

  /** Tells if all parts are done. */
  const move = ({ storeId, month }: OldTexts, until: number) =>
    withClient(async (client) => {
      await begin(client);
      await client.query(LIST);
      await (month
        ? client.query(LIST_LITTLE_USED, [storeId, month, maxLines])
        : client.query(LIST_RARE, [storeId, maxLines]));
      await client.query("analyze old_text");
      const { rows } = await client.query<{ part: number; first: string; last: string }>(
        `select part, ${month ? "$1::text" : "$1"} as first,
                to_char(${month ? lastDayOf("$1") : LAST_OLD_DAY}, 'YYYY-MM-DD') as last
         from old_text group by part order by part`,
        [month ?? "-infinity"],
      );
      await client.query("commit");
      for (const [index, { part, first, last }] of rows.entries()) {
        // The list can need all the time, so each run does one part or more.
        if (index > 0 && performance.now() > until) return false;
        await begin(client);
        // A different server counts, or the deletion of a store is not at its end.
        if (!(await tryLockInTransaction(client, "report", "all"))) {
          await client.query("rollback");
          return false;
        }
        await client.query(MOVE, [storeId, first, last, part]);
        await client.query("commit");
      }
      await client.query("drop table old_text");
      return true;
    });

  const findFullMonths = (storeId: StoreId) =>
    withClient(async (client) => {
      await begin(client);
      const { rows } = await client.query<{ month: string }>(FULL_MONTHS, [storeId, maxLines]);
      await client.query("commit");
      return rows.map(({ month }) => ({ storeId, month }));
    });

  /** Each server does this one time a day, because only midnight makes a text old. */
  return async () => {
    if (work.length === 0) {
      const { rows } = await pool.query<{ today: string }>(`select ${TODAY}::text as today`);
      if (rows[0]?.today === listedOn) return;
      const stores = await pool.query<{ storeId: StoreId }>('select id as "storeId" from store');
      work = stores.rows;
      listedOn = rows[0]?.today;
    }
    const until = performance.now() + CLEANING_MS;
    for (let next = work[0]; next; next = work[0]) {
      const { storeId, month } = next;
      let found: OldTexts[] = [];
      let isGood = false;
      try {
        if (!(await move(next, until))) return;
        if (!month) found = await findFullMonths(storeId);
        isGood = true;
      } catch (error) {
        const { code, name } = error as Error & { code?: string };
        const place = month ? `the month ${month.slice(0, 7)} of store` : "store";
        log(`The server did not remove the old texts of ${place} ${storeId}: ${code ?? name}`);
      }
      work.splice(0, 1, ...found);
      // This also fails when the database does not answer. The next run then continues with the others.
      if (!isGood) await pool.query("select 1");
      if (performance.now() > until) return;
    }
  };
}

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

export interface ReportsOptions {
  log?: (message: string) => void;
  maxOldLines?: number;
}
export function createReports(
  pool: Pool,
  { log = () => {}, maxOldLines = MAX_OLD_LINES }: ReportsOptions = {},
): Reports {
  const removeOldTexts = createCleaning(pool, maxOldLines, log);
  return {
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
         order by ${order} desc, sum(suggestions) desc, text collate "und-x-icu" limit $5`,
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
        const { rows } = await lock.client.query<{ day: string }>(
          `select to_char(greatest(max(day) - 1, ${TODAY} - ${EVENT_DAYS - 2}), 'YYYY-MM-DD') as day
         from search_total`,
        );
        await lock.client.query(COUNT, [rows[0]?.day]);
        for (const table of ["search_total", "event_day"]) {
          await lock.client.query(
            `delete from ${table} where day < ${TODAY} - interval '${TOTAL_MONTHS} months'`,
          );
        }
        await lock.client.query("commit");
      } finally {
        await lock.release();
      }
      // A fault here must not remove the count.
      await removeOldTexts();
    },
  };
}
