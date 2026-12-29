import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { avoidMidnight } from "../../../tests/acceptance/midnight.ts";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createCatalog,
  createEvents,
  createReports,
  limitKeptEvents,
  migrate,
  type StoreId,
} from "./index.ts";
import { selectDays } from "./kept-events.ts";

let database: TestDatabase;
let pool: Pool;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  // So that a test can move the totals to a different day.
  await pool.query(
    `alter table search_revenue drop constraint search_revenue_store_id_day_market_id_text_fkey;
     alter table search_revenue add foreign key (store_id, day, market_id, text)
       references search_total on update cascade on delete cascade`,
  );
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});
beforeEach(async () => {
  await avoidMidnight(30_000);
  await pool.query("delete from store");
}, 60_000);

const newStore = () => createCatalog(pool).createStore({ defaultLocale: "en" });

/** The oldest day comes first. The last days are not done, because a count needs them. */
const daysOf = (storeId: string, events: number[], notDone = 0) =>
  events.map((count, at) => ({
    storeId: storeId as StoreId,
    day: `2026-01-${String(at + 1).padStart(2, "0")}`,
    events: count,
    isDone: at < events.length - notDone,
  }));

it.each([
  { max: 60, deleted: {}, total: 60 },
  { max: 59, deleted: { a: "2026-01-01" }, total: 50 },
  // The stores then have 30 and 20 events, and later 20 and 20.
  { max: 40, deleted: { a: "2026-01-02" }, total: 40 },
  { max: 35, deleted: { a: "2026-01-03" }, total: 30 },
  { max: 20, deleted: { a: "2026-01-03", b: "2026-01-02" }, total: 20 },
])("takes the oldest days of the largest store, for a maximum of $max", (wanted) => {
  const days = [...daysOf("a", [10, 10, 10, 10]), ...daysOf("b", [5, 5, 5, 5])];
  const { lastDays, total } = selectDays(days, wanted.max);
  expect({ deleted: Object.fromEntries(lastDays), total }).toEqual({
    deleted: wanted.deleted,
    total: wanted.total,
  });
});

it("does not take a day that a count needs, and then uses the next store", () => {
  const days = [...daysOf("a", [1, 50, 50], 2), ...daysOf("b", [5, 5, 5], 2)];
  const { lastDays, total } = selectDays(days, 10);
  expect(Object.fromEntries(lastDays)).toEqual({ a: "2026-01-01", b: "2026-01-01" });
  expect(total).toBe(110);
});

/** Moves all data one day into the past. */
const nextDay = () =>
  pool.query(
    `update event set at = at - interval '1 day';
     update event_day set day = day - 1000, counted_at = counted_at - interval '1 day';
     update event_day set day = day + 999;
     update search_total set day = day - 1000; update search_total set day = day + 999`,
  );
const search = (text = "lamp") =>
  ({ id: randomUUID(), type: "search", text, locale: "en", total: 1 }) as const;
const keptDays = async (storeId: StoreId) => {
  const { rows } = await pool.query<{ age: number }>(
    `select distinct (now() at time zone 'UTC')::date - (at at time zone 'UTC')::date as age
     from event where store_id = $1 order by age desc`,
    [storeId],
  );
  return rows.map(({ age }) => age);
};

it("keeps the events that no report has, and tells the operator", async () => {
  const events = createEvents(pool, 1000);
  const [counted, waiting] = [await newStore(), await newStore()];
  const visit = () => ({ session: randomUUID(), market: "uk" });
  for (let day = 0; day < 6; day++) {
    if (day > 0) await nextDay();
    for (const store of [counted, waiting]) await events.save(store, visit(), [search()]);
  }
  await createReports(pool, { log: () => {} }).refresh();
  // As if the count of this store failed on all days.
  await pool.query("delete from search_total where store_id = $1", [waiting]);
  await pool.query("update event_day set counted_at = day where store_id = $1", [waiting]);

  const lines: string[] = [];
  await limitKeptEvents(pool, 100, (line) => lines.push(line));
  expect(await keptDays(counted), "below the maximum").toEqual([5, 4, 3, 2, 1, 0]);
  expect(lines).toEqual([]);
  await limitKeptEvents(pool, 0, (line) => lines.push(line));
  expect(await keptDays(counted), "a visit can go past midnight").toEqual([1, 0]);
  expect(await keptDays(waiting)).toEqual([5, 4, 3, 2, 1, 0]);
  expect(lines).toEqual([expect.stringMatching(/keeps 8 events.*MAX_KEPT_EVENTS is 0/)]);
});

it("ends a day at midnight in UTC, also with a database in a different time zone", async () => {
  const west = new Pool({ connectionString: database.url, options: "-c timezone=Etc/GMT+8" });
  const east = new Pool({ connectionString: database.url, options: "-c timezone=Etc/GMT-8" });
  const edges = `(now() at time zone 'UTC')::date - 3 + interval '1 day' * day`;
  for (const other of [west, east]) {
    const store = await newStore();
    // One second before and after the start of each of the last three days.
    await pool.query(
      `insert into event (store_id, id, line, at, session, market_id, type, text, locale, total)
       select $1, gen_random_uuid(), 0, (${edges} + side * interval '1 second') at time zone 'UTC',
              gen_random_uuid(), 'uk', 'search', 'lamp', 'en', 1
       from generate_series(1, 3) as day, unnest(array[-1, 1]) as side`,
      [store],
    );
    await pool.query(
      `insert into event_day (store_id, day, saved, is_full, counted_at)
       select $1, (now() at time zone 'UTC')::date - day, 2, false, now() - day * interval '1 day'
       from generate_series(0, 3) as day`,
      [store],
    );
    await createReports(pool, { log: () => {} }).refresh();
    await limitKeptEvents(other, 0, () => {});
    const { rows } = await pool.query(
      `select to_char(at at time zone 'UTC', 'HH24:MI:SS') as time from event
       where store_id = $1 order by at`,
      [store],
    );
    // The last second of the day before yesterday is away, and all of yesterday and today stays.
    expect(rows.map(({ time }) => time)).toEqual(["00:00:01", "23:59:59", "00:00:01"]);
    await pool.query("delete from store");
  }
  await Promise.all([west.end(), east.end()]);
});

it("does not wait for an event that a different transaction locked", async () => {
  const store = await newStore();
  const events = createEvents(pool, 1000);
  for (let day = 0; day < 4; day++) {
    if (day > 0) await nextDay();
    for (let count = 0; count < 2; count++) {
      await events.save(store, { session: randomUUID(), market: "uk" }, [search()]);
    }
  }
  await createReports(pool, { log: () => {} }).refresh();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select from event where store_id = $1 order by at limit 1 for update", [
      store,
    ]);
    await limitKeptEvents(pool, 0, () => {});
    expect(await keptDays(store)).toEqual([3, 1, 0]);
  } finally {
    await client.query("rollback");
    client.release();
  }
  await limitKeptEvents(pool, 0, () => {});
  expect(await keptDays(store), "the next run gets it").toEqual([1, 0]);
}, 20_000);

it("writes no line at exactly the maximum", async () => {
  const store = await newStore();
  await createEvents(pool, 1000).save(store, { session: randomUUID(), market: "uk" }, [search()]);
  const lines: string[] = [];
  await limitKeptEvents(pool, 1, (line) => lines.push(line));
  expect(lines).toEqual([]);
  await limitKeptEvents(pool, 0, (line) => lines.push(line));
  expect(lines).toHaveLength(1);
});

it("deletes more than one group of events, also with two servers", async () => {
  const store = await newStore();
  const report = createReports(pool, { log: () => {} });
  await pool.query(
    `insert into event (store_id, id, line, at, session, market_id, type, text, locale, total)
     select $1, gen_random_uuid(), 0, now() - day * interval '1 day', gen_random_uuid(), 'uk',
            'search', 'lamp', 'en', 1
     from generate_series(0, 4) as day, generate_series(1, 12000)`,
    [store],
  );
  await pool.query(
    `insert into event_day (store_id, day, saved, is_full, counted_at)
     select $1, (now() at time zone 'UTC')::date - day, 12000, false, now() - day * interval '1 day'
     from generate_series(0, 4) as day`,
    [store],
  );
  await report.refresh();
  const limit = () => limitKeptEvents(pool, 30_000, () => {});
  await Promise.all([limit(), limit()]);
  // A group that the other server had is for the next run.
  await limit();
  expect(await keptDays(store)).toEqual([1, 0]);
  const { rows } = await pool.query("select sum(searches)::int as sum from search_total");
  expect(rows).toEqual([{ sum: 60_000 }]);
});

/** Gives the same numbers for the same seed. */
function createRandom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % below;
  };
}

/** Eight days of visits. Some of them go past midnight. All totals of the store at the end. */
async function live(seed: number, isLimited: boolean) {
  const store = await newStore();
  const random = createRandom(seed);
  const report = createReports(pool, { log: () => {} });
  const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  let last = 0;
  const visits: { session: string; searches: string[] }[] = [];
  for (let day = 0; day < 8; day++) {
    if (day > 0) await nextDay();
    const texts: unknown[][] = [];
    for (let count = 0; count < 200; count++) {
      const isOld = visits.length > 0 && random(4) > 0;
      const visit = isOld
        ? (visits.at(-1 - random(Math.min(visits.length, 60))) as (typeof visits)[number])
        : { session: id(++last), searches: [] };
      if (!isOld) visits.push(visit);
      const type = ["search", "click", "cart", "order"][random(4)] as string;
      const found = visit.searches[random(visit.searches.length || 1)];
      if (type !== "search" && !found) continue;
      const event = id(++last);
      if (type === "search") visit.searches.push(event);
      const isSearch = type === "search";
      const isOrder = type === "order";
      texts.push([
        ...[event, visit.session, type, isSearch ? `text ${random(5)}` : null],
        ...[isSearch ? random(3) : null, type === "click" ? found : null],
        ...[isSearch ? null : String(random(2)), isOrder ? "GBP" : null, isOrder ? "2.5" : null],
        count * 7 + random(7),
      ]);
    }
    // Two parts of the day, each with a count.
    for (const isMorning of [true, false]) {
      const part = texts.filter((row) => (row[9] as number) < 720 === isMorning);
      for (const row of part) {
        await pool.query(
          `insert into event (store_id, id, line, session, market_id, type, text, locale, total,
                              search_id, position, product_id, quantity, currency, amount, at)
           select $1, $2, 0, $3, 'uk', $4, $5, case when $4 = 'search' then 'en' end, $6::int, $7::uuid,
                  case when $4 = 'click' then 1 end, $8,
                  case when $4 in ('cart', 'order') then 1 end, $9, $10::numeric,
                  ((now() at time zone 'UTC')::date + $11::int * interval '1 minute') at time zone 'UTC'`,
          [store, ...row],
        );
      }
      await pool.query(
        `insert into event_day as old (store_id, day, saved, is_full)
         values ($1, (now() at time zone 'UTC')::date, $2, false)
         on conflict (store_id, day) do update set saved = old.saved + excluded.saved`,
        [store, part.length],
      );
      await report.refresh();
      if (isLimited) await limitKeptEvents(pool, 0, () => {});
    }
  }
  const { rows } = await pool.query(
    `select day::text, text, searches, without_results, suggestions, clicked, carted, ordered,
            (select sum(amount) from search_revenue revenue
             where (revenue.store_id, revenue.day, revenue.market_id, revenue.text)
                 = (total.store_id, total.day, total.market_id, total.text)) as revenue
     from search_total total where store_id = $1 order by day, text`,
    [store],
  );
  const kept = await keptDays(store);
  await pool.query("delete from store");
  return { rows, kept };
}

it.each([1, 2, 3])(
  "gives the same reports with and without the deletion (%i)",
  async (seed) => {
    const all = await live(seed, false);
    const limited = await live(seed, true);
    expect(all.kept).toHaveLength(8);
    expect(limited.kept.length).toBeLessThanOrEqual(3);
    expect(all.rows.filter(({ ordered }) => ordered > 0).length).toBeGreaterThan(5);
    expect(limited.rows).toEqual(all.rows);
  },
  60_000,
);
