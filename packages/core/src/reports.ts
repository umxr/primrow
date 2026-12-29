import type { Pool, PoolClient } from "pg";
import { EVENT_DAYS, TODAY } from "./events.ts";
import { lockInTransaction, tryLock, tryLockInTransaction } from "./lock.ts";
import type { StoreId } from "./model.ts";
import { inTransaction, inTransactionOf } from "./transaction.ts";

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
   * Counts the new events of each store, and deletes the totals that are too old. Then it removes old
   * texts with few uses, for a limited time. The next run continues. A store with a fault gets a line
   * in the log, and does not stop the others.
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

/** The same for all days that are not old yet, together. */
const MAX_RECENT_LINES = 2_000_000;

/**
 * For each statement of the count of one store. The longest one needs some seconds for a store at its
 * maximum number of events. After a fault of some days, the next count has the events of all these days.
 */
const MAX_COUNT_MS = 120_000;
/** For each statement that removes old texts. One part needs some seconds. */
const MAX_CLEANING_TIME = "2min";
/** After this time, the next count is more important than the old texts. */
const CLEANING_MS = 60_000;

/**
 * The server deletes the oldest events during a day, and a new count of an older day would be too
 * small.
 */
const FIRST_FULL_DAY = `${TODAY} - ${EVENT_DAYS - 2}`;

/** A day of a store that can have events without a count. A day that is over needs one more count. */
const NOT_COMPLETE = `
  day >= ${FIRST_FULL_DAY} and counted_at < (day + 1)::timestamp at time zone 'UTC'`;

/**
 * The first day that the next count of the store reads. A visit can go past midnight, so the day before
 * can also have new actions. Without totals, all days are new.
 */
export const firstDayOf = (storeId: string) => `
  select to_char(greatest(${FIRST_FULL_DAY}, least(
           coalesce(max(day), ${FIRST_FULL_DAY}),
           (select min(day) from event_day where store_id = ${storeId} and ${NOT_COMPLETE})
         ) - 1), 'YYYY-MM-DD') as day
  from search_total where store_id = ${storeId}`;

/**
 * Without a new search, the last total would stay the same, and each count would read all events after
 * it again. This gives the last day with an event a line without numbers.
 */
const MARK_LAST_DAY = `
  insert into search_total (store_id, day, market_id, text)
  select store_id, day, market_id, ''
  from (
    select store_id, market_id, (at at time zone 'UTC')::date as day
    from event where store_id = $2 and at >= $1::timestamp at time zone 'UTC'
    order by at desc limit 1
  ) last
  where not exists (select from search_total where store_id = $2 and day >= last.day)`;

/** A busy store comes after the others, so they do not wait for it. */
const STORES = `
  select id from store
  order by (
    select sum(saved) from event_day where store_id = store.id and day >= ${TODAY} - 1
  ) nulls first`;

/**
 * For one text on one day in one market. A program can send an order in each currency of the world, and
 * each of them is a line. A text could then push the texts of real shoppers out of the maximum of
 * lines. Most markets have one currency, and a market with many countries can have more.
 */
const MAX_CURRENCIES = 10;

/**
 * Counts each day of the store $2 again from its events, so that a second run gives the same numbers.
 * An order goes to the last click on the same product in the same visit, and to the day of the search
 * of this click.
 *
 * A program can send many thousands of events in one visit. A join of the clicks with the orders
 * would then need the square of this number, so "led" reads the actions one time in their order:
 * each click starts a new group, and the actions after it belong to it.
 *
 * The revenue in the currencies above the maximum goes to the line without a text. A currency that
 * already has a line keeps it. Else an earlier line would stay, and its revenue would count two times.
 * "placed" selects the store and the days before the join. Else PostgreSQL reads the lines of all stores.
 *
 * PostgreSQL expects one event for a store that it does not know yet. It can then compare each search
 * with each action, so `countStore` does not permit such a plan.
 */
const COUNT = `
  with action as (
    select *, count(*) filter (where type = 'click') over (
             partition by store_id, session, product_id order by at, type <> 'click', id, line
           ) as clicks
    from event
    where store_id = $2 and type <> 'search' and at >= $1::timestamp at time zone 'UTC'
  ), led as materialized (
    select id, type, currency, amount, first_value(search_id) over (
             partition by store_id, session, product_id, clicks order by at, type <> 'click', id, line
           ) as search_id
    from action where clicks > 0
  ), outcome as (
    select search_id, bool_or(type = 'cart') as carted, bool_or(type = 'order') as ordered
    from led group by 1
  ), result as materialized (
    select store_id, id, (at at time zone 'UTC')::date as day, market_id,
           coalesce(text, '') as text, total, partial,
           -- One text counts one time in a visit. Without the text, each search is a different one.
           case when text is null then id else session end as visit,
           outcome.search_id is not null as clicked, carted, ordered
    from event left join outcome on id = outcome.search_id
    where store_id = $2 and type = 'search' and at >= $1::timestamp at time zone 'UTC'
  ), revenue as materialized (
    select store_id, day, market_id, text, led.currency, sum(led.amount) as amount,
           count(distinct led.id) as orders
    from led join result on led.search_id = result.id
    where led.type = 'order'
    group by 1, 2, 3, 4, 5
  ), placed as materialized (
    select store_id, day, market_id, currency, revenue.amount,
           case when old.amount is null and row_number() over (
             partition by day, market_id, text order by old.amount is null, orders desc, currency
           ) > ${MAX_CURRENCIES} then '' else text end as text
    from revenue left join (
      select * from search_revenue where store_id = $2 and day >= $1::date
    ) as old using (store_id, day, market_id, text, currency)
  ), once as (
    select store_id, day, market_id, text, count(total) > 0 as searched,
           bool_or(total = 0) as without_results, bool_or(partial and total > 0) as partial,
           count(total) < count(*) as suggested,
           bool_or(clicked and total is not null) as clicked,
           bool_or(carted and total is not null) as carted,
           bool_or(ordered and total is not null) as ordered
    from result group by 1, 2, 3, 4, visit
    union all
    -- A line of the revenue needs its line of the numbers.
    select distinct store_id, day, market_id, '', false, false, false, false, false, false, false
    from placed where text = ''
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
  select store_id, day, market_id, text, currency, sum(amount) from placed group by 1, 2, 3, 4, 5
  on conflict (store_id, day, market_id, text, currency) do update set amount = excluded.amount
  where old.amount <> excluded.amount`;

/** Stops with an error when the store needs too much time. The totals then stay as they were. */
async function countStore(client: PoolClient, storeId: StoreId, maxMs: number) {
  // Without the setting for the joins, PostgreSQL can compare each line with each other line. See COUNT.
  await client.query(`set local statement_timeout = ${maxMs}; set local enable_nestloop = off`);
  // An older version of the server has this lock while it counts all stores.
  await lockInTransaction(client, "report", "all", "shared");
  // Only a deletion of the store has this lock too, and such a store needs no count. A lock of the
  // store itself would also stop the removal of its products until the end of the count.
  if (!(await tryLockInTransaction(client, "report", storeId))) return;
  const { rows } = await client.query<{ day: string }>(firstDayOf("$1"), [storeId]);
  const day = rows[0]?.day;
  await client.query(COUNT, [day, storeId]);
  await client.query(MARK_LAST_DAY, [day, storeId]);
  await client.query(
    "update event_day set counted_at = now() where store_id = $1 and day >= $2::date",
    [storeId, day],
  );
}

async function deleteOldTotals(client: PoolClient) {
  await client.query(`set local statement_timeout = ${MAX_COUNT_MS}`);
  // The deletion of a store locks the same lines in a different order. The next run gets them.
  if (!(await tryLockInTransaction(client, "report", "all"))) return;
  for (const table of ["search_total", "event_day"]) {
    await client.query(
      `delete from ${table} where day < ${TODAY} - interval '${TOTAL_MONTHS} months'`,
    );
  }
}

/** Gives the stores with events that wait for a count for more than one hour. */
export async function findLateReports(pool: Pool): Promise<Set<StoreId>> {
  const { rows } = await pool.query<{ id: StoreId }>(
    `select distinct store_id as id from event_day
     where ${NOT_COMPLETE} and counted_at < now() - interval '1 hour'`,
  );
  return new Set(rows.map(({ id }) => id));
}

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

/**
 * The months with more lines than the limit $2. Only complete months, so that a text has all its
 * numbers of a month or none of them.
 */
const FULL_MONTHS = `
  select to_char(month, 'YYYY-MM-DD') as first,
         to_char((month + interval '1 month')::date - 1, 'YYYY-MM-DD') as last
  from (
    select date_trunc('month', day::timestamp)::date as month
    from (${linesBetween("'-infinity'", LAST_OLD_DAY)}) line
  ) one
  group by one.month
  having count(*) > $2 and (one.month + interval '1 month')::date <= ${TODAY} - ${EVENT_DAYS}
  order by one.month`;

/**
 * The days after the old months, when they have more lines than the limit $2. The next count writes the
 * numbers of its days again, so these must stay. It never starts on an earlier day than this one.
 */
const FULL_RECENT_DAYS = `
  select to_char(first, 'YYYY-MM-DD') as first, to_char(last, 'YYYY-MM-DD') as last
  from (
    select date_trunc('month', (${TODAY} - ${EVENT_DAYS})::timestamp)::date as first,
           next.day::date - 1 as last
    from (${firstDayOf("$1")}) next
  ) recent
  where (select count(*) from (${linesBetween("recent.first", "recent.last")}) line) > $2`;

/**
 * The texts of the store $1 between the days $2 and $3, from the line above the limit $4. An older
 * version wrote a line for each currency, so a program could make many thousands of lines for one text.
 * Such a text must not push out all others, so it goes first when it has more than half of the limit. A
 * popular text also has many lines, one for each day and market, but much fewer than that. One part has
 * $5 lines.
 */
const LIST_LITTLE_USED = `
  insert into old_text
  select div(total - until, $5), text
  from (
    select text, sum(lines) over () as total,
           sum(lines) over (order by lines > $4 / 2, uses desc, text collate "C") as until
    from (
      select text, count(*) as lines, sum(uses) as uses
      from (${linesBetween("$2", "$3")}) line group by 1
    ) used
  ) ranked
  where until > $4`;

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
  where search_revenue.store_id = $1 and search_revenue.day between $2 and $3
  group by 1, 2, 3, 5
  on conflict (store_id, day, market_id, text, currency)
    do update set amount = old.amount + excluded.amount`;

/** The rare texts of a store, or the little used ones of a period that has too many lines. */
interface OldTexts {
  storeId: StoreId;
  period?: { first: string; last: string; maxLines: number; name: string };
}

/**
 * Moves the numbers of old texts to the line without a text. One transaction has one part, so that the
 * work of a large month is not lost, and the deletion of a store does not wait for long.
 */
function createCleaning(
  pool: Pool,
  maxOldLines: number,
  maxRecentLines: number,
  log: (message: string) => void,
) {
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
  /** Without the setting for the joins, PostgreSQL can compare each line with each text. See COUNT. */
  const begin = (client: PoolClient) =>
    client.query(
      `begin; set local statement_timeout = '${MAX_CLEANING_TIME}'; set local enable_nestloop = off`,
    );

  /** Tells if all parts are done. */
  const move = ({ storeId, period }: OldTexts, until: number) =>
    withClient(async (client) => {
      await begin(client);
      await client.query(LIST);
      await (period
        ? client.query(LIST_LITTLE_USED, [
            storeId,
            period.first,
            period.last,
            period.maxLines,
            maxOldLines,
          ])
        : client.query(LIST_RARE, [storeId, maxOldLines]));
      await client.query("analyze old_text");
      const { rows } = await client.query<{ part: number; first: string; last: string }>(
        `select part, $1::text as first,
                coalesce($2::text, to_char(${LAST_OLD_DAY}, 'YYYY-MM-DD')) as last
         from old_text group by part order by part`,
        [period?.first ?? "-infinity", period?.last ?? null],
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

  const findFullPeriods = (storeId: StoreId) =>
    withClient(async (client) => {
      const find = async (query: string, maxLines: number, nameOf: (first: string) => string) => {
        await begin(client);
        const { rows } = await client.query<{ first: string; last: string }>(query, [
          storeId,
          maxLines,
        ]);
        await client.query("commit");
        return rows.map(({ first, last }) => ({
          storeId,
          period: { first, last, maxLines, name: nameOf(first) },
        }));
      };
      return [
        ...(await find(FULL_RECENT_DAYS, maxRecentLines, () => "the last days")),
        ...(await find(FULL_MONTHS, maxOldLines, (first) => `the month ${first.slice(0, 7)}`)),
      ];
    });

  /** Each server does this one time a day, because only midnight makes a text old or ends a day. */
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
      const { storeId, period } = next;
      let found: OldTexts[] = [];
      let isGood = false;
      try {
        if (!(await move(next, until))) return;
        if (!period) found = await findFullPeriods(storeId);
        isGood = true;
      } catch (error) {
        const { code, name } = error as Error & { code?: string };
        const place = period ? `${period.name} of store` : "store";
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
  /** For each store, in one month that is old, and in all days after these months. */
  maxOldLines?: number;
  maxRecentLines?: number;
  /** For each statement of the count of one store. */
  maxCountMs?: number;
}
export function createReports(
  pool: Pool,
  {
    log = () => {},
    maxOldLines = MAX_OLD_LINES,
    maxRecentLines = MAX_RECENT_LINES,
    maxCountMs = MAX_COUNT_MS,
  }: ReportsOptions = {},
): Reports {
  const removeOldTexts = createCleaning(pool, maxOldLines, maxRecentLines, log);
  /** The next run counts them last, because a count that ends its connection also ends the run. */
  const failed = new Set<StoreId>();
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
      // One server is sufficient. Two of them would do the same work.
      const run = await tryLock(pool, "report", "run");
      if (!run) return;
      const { client } = run;
      try {
        const { rows } = await client.query<{ id: StoreId }>(STORES);
        const others = rows.map(({ id }) => id).filter((id) => !failed.has(id));
        for (const id of [...others, ...failed]) {
          failed.delete(id);
          try {
            await inTransactionOf(client, () => countStore(client, id, maxCountMs));
          } catch (error) {
            failed.add(id);
            const { code, name } = error as Error & { code?: string };
            log(`The server did not count the searches of store ${id}: ${code ?? name}`);
            // The lock is lost together with the connection.
            const isLost = await client.query("select 1").then(
              () => false,
              () => true,
            );
            if (isLost) break;
          }
        }
      } finally {
        await run.release();
      }
      await inTransaction(pool, deleteOldTotals);
      // A fault here must not remove the count.
      await removeOldTexts();
    },
  };
}
