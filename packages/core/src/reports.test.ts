import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { avoidMidnight } from "../../../tests/acceptance/midnight.ts";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createCatalog,
  createEvents,
  createReports,
  findLateReports,
  migrate,
  type StoreId,
} from "./index.ts";

let database: TestDatabase;
let pool: Pool;
let store: StoreId;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});
beforeEach(async () => {
  await avoidMidnight(15_000);
  await pool.query("delete from store");
  store = await newStore();
}, 30_000);

const newStore = () => createCatalog(pool).createStore({ defaultLocale: "en" });

const MAX = 100;
const START = "date_trunc('month', (now() at time zone 'UTC')::date - interval '90 days')::date";
/** The first day of a month. The month 0 is the last one that ended 90 days ago or more. */
const month = (number: number) => `(${START} + interval '${number - 1} months')::date`;
const lastDay = (number: number) => `(${month(number + 1)} - 1)`;

/** The numbers of texts on one day. All of them have the same uses. */
async function add(
  day: string,
  texts: string[],
  { searches = 0, suggestions = 0, storeId = store } = {},
) {
  await pool.query(
    `insert into search_total (store_id, day, market_id, text, searches, suggestions,
                               without_results, partial, clicked, carted, ordered)
     select $1, ${day}, 'uk', text, $3, $4, 1, 2, 3, 4, 5 from unnest($2::text[]) as text`,
    [storeId, texts, searches, suggestions],
  );
}
const addRevenue = (day: string, text: string, currencies: string[], storeId = store) =>
  pool.query(`insert into search_revenue select $1, ${day}, 'uk', $2, unnest($3::text[]), 1.5`, [
    storeId,
    text,
    currencies,
  ]);
const named = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, at) => `text ${String(from + at).padStart(3, "0")}`);

async function textsOf(number: number, storeId = store) {
  const { rows } = await pool.query<{ text: string }>(
    `select distinct text collate "C" as text from search_total
     where store_id = $1 and day between ${month(number)} and ${lastDay(number)} and text <> ''
     order by 1`,
    [storeId],
  );
  return rows.map(({ text }) => text);
}
/** All that a report shows without its texts. */
const numbersOf = async (storeId = store) => {
  const { rows } = await pool.query(
    `select day::text, null as currency,
            array[sum(searches), sum(suggestions), sum(without_results), sum(partial), sum(clicked),
                  sum(carted), sum(ordered)] as numbers
     from search_total where store_id = $1 group by 1
     union all
     select day::text, currency, array[sum(amount)]
     from search_revenue where store_id = $1 group by 1, 2
     order by 1, 2`,
    [storeId],
  );
  return rows;
};
const clean = (log?: (line: string) => void) =>
  createReports(pool, { maxOldLines: MAX, ...(log && { log }) }).refresh();

it("removes a little used text only from its month, with all days of this month", async () => {
  await add(month(0), ["popular"], { searches: 60 });
  await add(lastDay(0), ["popular"], { searches: 60 });
  // The suggestions are uses too.
  await add(month(0), ["opened"], { suggestions: 50 });
  await add(month(0), named(1, 119), { searches: 10 });
  await add(lastDay(0), named(120, 120), { searches: 10 });
  await addRevenue(lastDay(0), "text 120", ["EUR", "GBP"]);
  // The same texts, in a month below the limit and in one that is not old in full.
  await add(lastDay(-1), named(110, 120), { searches: 10 });
  await add(month(1), named(1, 120), { searches: 10 });
  const before = await numbersOf();

  await clean();
  // "popular" has 2 lines, and the others have 1.
  expect(await textsOf(0)).toEqual(["opened", "popular", ...named(1, 97)]);
  expect(await textsOf(-1)).toEqual(named(110, 120));
  expect(await textsOf(1)).toEqual(named(1, 120));
  expect(await numbersOf()).toEqual(before);
});

it("removes a text with a very large number of lines before the usual ones", async () => {
  await add(month(0), ["heavy"], { searches: 1000 });
  const currencies = Array.from({ length: 150 }, (_, at) => `C${at}`);
  await addRevenue(month(0), "heavy", currencies);
  await add(month(0), named(1, 80), { searches: 10 });
  const before = await numbersOf();
  await clean();
  expect(await textsOf(0)).toEqual(named(1, 80));
  expect(await numbersOf()).toEqual(before);
});

/** PostgreSQL refuses to delete these texts, as when a statement needs too much time. */
async function refuse(text: string, storeId: StoreId) {
  await pool.query(
    `create or replace function refuse() returns trigger language plpgsql as $$
     begin
       if old.text = '${text}' and old.store_id = '${storeId}' then
         raise exception 'too slow' using errcode = '57014';
       end if;
       return old;
     end $$;
     create trigger refuse before delete on search_total for each row execute function refuse()`,
  );
  return () => pool.query("drop trigger refuse on search_total");
}

const daysAgo = (days: number) => `((now() at time zone 'UTC')::date - ${days})`;
/** The texts of the last days, together with the number of their lines. */
async function recentLines(from: number | string, to: number) {
  const { rows } = await pool.query<{ line: string }>(
    `select text || ' ' || count(*) as line from search_total
     where store_id = $1 and day between ${typeof from === "number" ? daysAgo(from) : from} and ${daysAgo(to)} and text <> ''
     group by text order by text collate "C"`,
    [store],
  );
  return rows.map(({ line }) => line);
}
const cleanRecent = (maxRecentLines: number, log?: (line: string) => void) =>
  createReports(pool, { maxOldLines: MAX, maxRecentLines, ...(log && { log }) }).refresh();

it("keeps the most used text, also with a line for each day and market", async () => {
  // 80 days with 5 searches in each of 9 markets, and 130 other texts for each day.
  await pool.query(
    `insert into search_total (store_id, day, market_id, text, searches)
     select $1::uuid, ${daysAgo(0)} - day, 'market ' || market, 'dress', 5
     from generate_series(0, 80) as day, generate_series(1, 9) as market
     union all
     select $1::uuid, ${daysAgo(0)} - day, 'uk', 'text ' || day || '/' || number, 1
     from generate_series(0, 80) as day, generate_series(1, 130) as number`,
    [store],
  );
  const before = await numbersOf();
  await cleanRecent(5000);
  expect(await recentLines(80, 2)).toHaveLength(5000 - 79 * 9 + 1);
  expect((await recentLines(80, 2))[0]).toBe("dress 711");
  expect(await numbersOf()).toEqual(before);
  // Without the setting for the joins, the cleaning compares each line with each text, and needs 50 s.
}, 20_000);

it("keeps a maximum of lines for the days that are not old, and does not touch the last two", async () => {
  await add(month(1), ["popular"], { searches: 60 });
  await add(daysAgo(2), ["popular"], { searches: 60 });
  await add(month(1), named(1, 119), { searches: 10 });
  await add(daysAgo(2), named(120, 160), { searches: 2 });
  await addRevenue(daysAgo(2), "text 160", ["EUR", "GBP"]);
  for (const day of [1, 0]) await add(daysAgo(day), named(1, 160), { searches: 1 });
  await add(lastDay(0), ["old"], { searches: 10 });
  const before = await numbersOf();

  await cleanRecent(1000);
  expect(await recentLines(month(1), 2), "below the maximum").toHaveLength(161);
  for (let run = 0; run < 2; run++) {
    await cleanRecent(150);
    // "popular" has 2 lines, and the others have 1.
    const kept = ["popular 2", ...named(1, 148).map((text) => `${text} 1`)];
    expect(await recentLines(month(1), 2)).toEqual(kept);
    expect(await recentLines(1, 0)).toEqual(named(1, 160).map((text) => `${text} 2`));
    expect(await textsOf(0), "a different maximum").toEqual(["old"]);
    expect(await numbersOf()).toEqual(before);
  }
});

it("does not remove a text from a day that the next count reads again", async () => {
  // The last search of the store was five days ago. The next count thus starts six days ago.
  await save(store, named(1, 120));
  await moveBack(store, 5);
  await createReports(pool).refresh();
  await add(daysAgo(6), named(1, 120), { searches: 1 });
  const before = await numbersOf();
  await cleanRecent(100);
  expect(await recentLines(6, 5)).toEqual(named(1, 120).map((text) => `${text} 2`));

  await save(store, ["new"]);
  await cleanRecent(100);
  expect(await recentLines(6, 5)).toEqual(named(1, 50).map((text) => `${text} 2`));
  const numbers = async () => (await numbersOf()).slice(0, before.length);
  expect(await numbers()).toEqual(before);
  await save(store, ["new"]);
  await cleanRecent(100);
  expect(await numbers()).toEqual(before);
});

it("removes the texts of the last days in parts, and tells a fault without a text", async () => {
  await add(daysAgo(3), named(1, 600), { searches: 1 });
  await add(daysAgo(0), ["new"], { searches: 1 });
  const before = await numbersOf();
  // 350 lines are too many, so there are four parts. The last one has the text 251.
  const accept = await refuse("text 251", store);
  const lines: string[] = [];
  try {
    await cleanRecent(250, (line) => lines.push(line));
  } finally {
    await accept();
  }
  expect(await recentLines(3, 3)).toHaveLength(300);
  expect(lines).toEqual([
    `The server did not remove the old texts of the last days of store ${store}: 57014`,
  ]);
  expect(await numbersOf()).toEqual(before);
  await cleanRecent(250);
  expect(await recentLines(3, 3)).toEqual(named(1, 250).map((text) => `${text} 1`));
  expect(await numbersOf()).toEqual(before);
});

it("counts the new events and cleans the other months and stores when one month fails", async () => {
  const other = await newStore();
  for (const storeId of [store, other]) {
    for (const number of [0, -1]) {
      await add(month(number), named(1, 120), { searches: 10, storeId });
    }
    await add(month(-2), ["rare"], { searches: 1, storeId });
  }
  const only = `${month(-1)}`;
  await pool.query(
    `update search_total set text = 'text 999' where store_id = $1 and text = 'text 120' and day = ${only}`,
    [store],
  );
  const accept = await refuse("text 999", store);
  const lines: string[] = [];
  try {
    await createEvents(pool, 1000).save(store, { session: randomUUID(), market: "uk" }, [
      { id: randomUUID(), type: "search", text: "new", locale: "en", total: 1 },
    ]);
    await clean((line) => lines.push(line));
  } finally {
    await accept();
  }
  const { rows } = await pool.query("select searches from search_total where text = 'new'");
  expect(rows).toEqual([{ searches: 1 }]);
  expect(await textsOf(-1), "it failed").toHaveLength(120);
  expect(await textsOf(0)).toEqual(named(1, 100));
  expect(await textsOf(-2)).toEqual([]);
  for (const number of [0, -1]) expect(await textsOf(number, other)).toEqual(named(1, 100));
  expect(lines).toEqual([expect.stringContaining(store)]);
  expect(lines[0]).toContain("57014");
  expect(lines[0], "no text of a shopper").not.toContain("text 999");
});

it("continues a month that stopped in the middle, and removes no text in part", async () => {
  // Each text has two days. The texts above the limit need three parts.
  for (const day of [month(0), lastDay(0)]) await add(day, named(1, 200), { searches: 10 });
  const before = await numbersOf();
  const accept = await refuse("text 100", store);
  await clean();
  await accept();
  const kept = await textsOf(0);
  expect(kept.length).toBeGreaterThan(50);
  expect(kept.length).toBeLessThan(200);
  const { rows } = await pool.query(
    "select text from search_total where text <> '' group by 1 having count(*) <> 2",
  );
  expect(rows).toEqual([]);
  expect(await numbersOf()).toEqual(before);
  await clean();
  expect(await textsOf(0)).toEqual(named(1, 50));
  expect(await numbersOf()).toEqual(before);
});

it("lets the deletion of a store wait for a part, without a deadlock", async () => {
  await add(month(0), named(1, 150), { searches: 10 });
  const catalog = createCatalog(pool);
  const lines: string[] = [];
  const waiting = (count: number) =>
    vi.waitFor(async () => {
      const { rowCount } = await pool.query(
        `select from pg_stat_activity
         where wait_event_type = 'Lock' and datname = current_database()`,
      );
      expect(rowCount).toBe(count);
    });
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select from search_total where text = 'text 150' for update");
    const cleaning = clean((line) => lines.push(line));
    await waiting(1);
    const deletion = catalog.deleteStore(store);
    await waiting(2);
    await client.query("commit");
    await Promise.all([cleaning, deletion]);
  } finally {
    client.release();
  }
  expect(lines).toEqual([]);
  expect(await catalog.listStores()).toEqual([]);
});

it("stops the cleaning without a connection, and continues with the other stores", async () => {
  const stores = [store, await newStore(), await newStore(), await newStore()];
  for (const storeId of stores) await add(month(0), ["rare"], { searches: 1, storeId });
  const left = async () => {
    const { rows } = await pool.query("select from search_total where text = 'rare'");
    return rows.length;
  };

  let isLost = false;
  const lost = () => Promise.reject(Object.assign(new Error("lost"), { code: "ECONNREFUSED" }));
  const unsafe = {
    connect: () => (isLost ? lost() : pool.connect()),
    async query(text: string) {
      if (isLost) return lost();
      const result = await pool.query(text);
      // The server has its list of the stores, and now it loses the database.
      if (text.includes("from store")) isLost = true;
      return result;
    },
  } as unknown as Pool;
  const lines: string[] = [];
  const reports = createReports(unsafe, { log: (line) => lines.push(line) });
  await expect(reports.refresh()).rejects.toThrow("lost");
  // The log does not have one line for each store.
  expect(lines).toHaveLength(1);
  expect(await left()).toBe(4);

  isLost = false;
  await reports.refresh();
  expect(await left()).toBe(1);
});

const searchFor = (text: string) =>
  ({ id: randomUUID(), type: "search", text, locale: "en", total: 1 }) as const;
/** Each text is a different visit. */
async function save(storeId: StoreId, texts: string[]) {
  const events = createEvents(pool, 1000);
  for (const text of texts) {
    await events.save(storeId, { session: randomUUID(), market: "uk" }, [searchFor(text)]);
  }
}
async function countsOf(storeId: StoreId) {
  const { rows } = await pool.query<{ line: string }>(
    `select concat_ws(' ', (now() at time zone 'UTC')::date - day, text, searches, clicked, ordered,
              (select sum(amount) from search_revenue as revenue
               where (revenue.store_id, revenue.day, revenue.text) = (total.store_id, total.day, total.text))
            ) as line
     from search_total as total where store_id = $1 order by 1`,
    [storeId],
  );
  return rows.map(({ line }) => line);
}
/** The new totals of these texts wait for the test, or fail there. */
async function onInsert(text: string, action: string) {
  await pool.query(
    `create or replace function stop_count() returns trigger language plpgsql as $$
     begin
       if new.text = '${text}' then ${action}; end if;
       return new;
     end $$;
     create trigger stop_count before insert on search_total for each row execute function stop_count()`,
  );
  return () => pool.query("drop trigger stop_count on search_total");
}
const waitFor = (count: number, condition: string) =>
  vi.waitFor(async () => {
    const { rowCount } = await pool.query(
      `select from pg_stat_activity where datname = current_database() and ${condition}`,
    );
    expect(rowCount).toBe(count);
  });

it("stops the count of a store after its time, and counts the others", async () => {
  const [slow, other] = [store, await newStore()];
  await save(slow, ["slow", "hat"]);
  await save(other, ["hat", "hat", "hat"]);
  const accept = await onInsert("slow", "perform pg_sleep(60)");
  const lines: string[] = [];
  try {
    await createReports(pool, { log: (line) => lines.push(line), maxCountMs: 300 }).refresh();
  } finally {
    await accept();
  }
  expect(await countsOf(other)).toEqual(["0 hat 3 0 0"]);
  expect(await countsOf(slow), "all numbers of a store or none").toEqual([]);
  expect(lines).toEqual([`The server did not count the searches of store ${slow}: 57014`]);

  await createReports(pool).refresh();
  expect(await countsOf(slow)).toEqual(["0 hat 1 0 0", "0 slow 1 0 0"]);
  expect(await countsOf(other)).toEqual(["0 hat 3 0 0"]);
});

it("counts all other stores, and cleans, when the count of one store always ends its connection", async () => {
  const [first, second, third] = [store, await newStore(), await newStore()];
  await save(first, ["hat"]);
  await save(second, ["bad", "hat"]);
  await save(third, ["hat", "hat", "hat"]);
  await add("(now() at time zone 'UTC')::date - interval '26 months'", ["ancient"]);
  const accept = await onInsert("bad", "perform pg_terminate_backend(pg_backend_pid())");
  const lines: string[] = [];
  const reports = createReports(pool, { log: (line) => lines.push(line) });
  try {
    for (let run = 0; run < 2; run++) await reports.refresh();
  } finally {
    await accept();
  }
  expect(await countsOf(first)).toEqual(["0 hat 1 0 0"]);
  expect(await countsOf(second)).toEqual([]);
  expect(await countsOf(third)).toEqual(["0 hat 3 0 0"]);
  const line = `The server did not count the searches of store ${second}: 57P01`;
  expect(lines, "one line for each run").toEqual([line, line]);

  await reports.refresh();
  expect(await countsOf(first)).toEqual(["0 hat 1 0 0"]);
  expect(await countsOf(second)).toEqual(["0 bad 1 0 0", "0 hat 1 0 0"]);
  expect(await countsOf(third)).toEqual(["0 hat 3 0 0"]);
});

it("counts each event one time with more than one server, also with an older version", async () => {
  const stores = [store, await newStore(), await newStore()];
  for (const storeId of stores) await save(storeId, ["hat", "coat"]);
  // The older version has this lock while it counts all stores.
  const old = await pool.connect();
  const lines: string[] = [];
  try {
    await old.query("select pg_advisory_lock(hashtextextended('all', 5))");
    const servers = [1, 2, 3].map(() =>
      createReports(pool, { log: (line) => lines.push(line) }).refresh(),
    );
    await waitFor(1, "wait_event = 'advisory'");
    expect(await countsOf(store)).toEqual([]);
    await old.query("select pg_advisory_unlock_all()");
    await Promise.all(servers);
  } finally {
    old.release(true);
  }
  expect(lines).toEqual([]);
  for (const storeId of stores) {
    expect(await countsOf(storeId)).toEqual(["0 coat 1 0 0", "0 hat 1 0 0"]);
  }
});

it("gives the same numbers after the change of the day as one count of all events", async () => {
  const events = createEvents(pool, 1000);
  const visit = { session: randomUUID(), market: "uk" };
  const [late, next] = [searchFor("late"), searchFor("next")];
  const [day, time] = ["(now() at time zone 'UTC')::date", "at time zone 'UTC'"];
  const setTime = (id: string, at: string) =>
    pool.query(`update event set at = (${at}) ${time} where id = $1`, [id]);

  await events.save(store, visit, [late]);
  await setTime(late.id, `${day} - 1 + time '23:59'`);
  await createReports(pool).refresh();
  expect(await countsOf(store)).toEqual(["1 late 1 0 0"]);

  // The visit continues after midnight. Its order counts for the day of the search.
  const click = {
    id: randomUUID(),
    type: "click",
    search: late.id,
    product: "1",
    position: 1,
  } as const;
  const products = [{ product: "1", quantity: 1, amount: "5.10" }];
  const order = { id: randomUUID(), type: "order", currency: "GBP", products } as const;
  await events.save(store, visit, [click, order, next]);
  for (const [minute, { id }] of [click, order, next].entries()) {
    await setTime(id, `${day} + time '00:01' + interval '${minute} minutes'`);
  }
  const all = ["0 next 1 0 0", "1 late 1 1 1 5.10"];
  for (let run = 0; run < 2; run++) {
    await createReports(pool).refresh();
    expect(await countsOf(store)).toEqual(all);
  }
  await pool.query("delete from search_total");
  await createReports(pool).refresh();
  expect(await countsOf(store)).toEqual(all);
});

/** A visit with one search, a click, and one order of 1.00 in each of these currencies. */
async function buy(
  text: string,
  currencies: string[],
  { market = "uk", daysBack = 0, products = [{ product: "1", quantity: 1, amount: "1.00" }] } = {},
) {
  const search = searchFor(text);
  const events = [
    search,
    { id: randomUUID(), type: "click", search: search.id, product: "1", position: 1 } as const,
    ...currencies.map(
      (currency) => ({ id: randomUUID(), type: "order", currency, products }) as const,
    ),
  ];
  await createEvents(pool, 1000).save(store, { session: randomUUID(), market }, events);
  for (const [at, { id }] of events.entries()) {
    await pool.query(
      `update event set at = now() - $2 * interval '1 day' - interval '1 minute' + $3 * interval '1 ms'
       where id = $1`,
      [id, daysBack, at],
    );
  }
}
/** The currencies of each text, and the sum of the revenue in each one. */
async function revenueOf() {
  const { rows } = await pool.query<{ line: string; currencies: string[] }>(
    `select concat_ws(' ', (now() at time zone 'UTC')::date - day, market_id, text) as line,
            array_agg(currency || ' ' || amount::int order by currency) as currencies
     from search_revenue where store_id = $1 group by day, market_id, text`,
    [store],
  );
  return Object.fromEntries(rows.map(({ line, currencies }) => [line.trim(), currencies]));
}
const [EARLY, LATE] = [
  ["AUD", "CAD", "CHF", "DKK", "EUR", "GBP", "JPY", "NOK", "NZD", "PLN"],
  ["SEK", "USD"],
];
const once = (currencies: string[]) => currencies.map((currency) => `${currency} 1`);

it("keeps the revenue of a text in ten currencies for each day and market", async () => {
  const all = [...EARLY, ...LATE];
  await buy("world", all);
  await buy("world", all, { market: "fr" });
  await buy("world", all, { daysBack: 1 });
  await buy("globe", all);
  // The other numbers of the day without a text stay correct.
  await buy("ann@example.com", ["USD"]);
  for (let run = 0; run < 2; run++) {
    await createReports(pool).refresh();
    expect(await revenueOf()).toEqual({
      ...{ "0 uk world": once(EARLY), "0 fr world": once(EARLY), "1 uk world": once(EARLY) },
      ...{ "0 uk globe": once(EARLY), "0 uk": ["SEK 2", "USD 3"] },
      ...{ "0 fr": once(LATE), "1 uk": once(LATE) },
    });
  }
  const { rows } = await pool.query<{ line: string }>(
    `select concat_ws(' ', (now() at time zone 'UTC')::date - day, market_id, searches, clicked, ordered) as line
     from search_total where store_id = $1 and text = '' order by 1`,
    [store],
  );
  expect(rows.map(({ line }) => line)).toEqual(["0 fr 0 0 0", "0 uk 1 1 1", "1 uk 0 0 0"]);
});

it("keeps the currencies with the most orders, and not with the most products or money", async () => {
  await buy("world", [...EARLY, ...EARLY]);
  // One order with three products of 100.00.
  const products = Array.from({ length: 3 }, () => ({
    ...{ product: "1", quantity: 1, amount: "100.00" },
  }));
  await buy("world", ["AAA"], { products });
  await createReports(pool).refresh();
  const twice = EARLY.map((currency) => `${currency} 2`);
  expect(await revenueOf()).toEqual({ "0 uk world": twice, "0 uk": ["XXX 300"] });
});

it("does not look at the currencies of a different store", async () => {
  const today = "(now() at time zone 'UTC')::date";
  const other = await newStore();
  await add(today, ["world"], { storeId: other });
  await addRevenue(today, "world", LATE, other);
  await buy("world", [...EARLY, ...LATE]);
  await createReports(pool).refresh();
  expect(await revenueOf()).toEqual({ "0 uk world": once(EARLY), "0 uk": once(LATE) });
});

it("keeps a currency of a text that has a line, also when others have more orders later", async () => {
  await buy("world", EARLY);
  await createReports(pool).refresh();
  for (let visit = 0; visit < 2; visit++) await buy("world", LATE);
  await createReports(pool).refresh();
  expect(await revenueOf()).toEqual({ "0 uk world": once(EARLY), "0 uk": ["SEK 2", "USD 2"] });
});

it("keeps a currency that has a line also on the first day that the count reads", async () => {
  await buy("world", EARLY, { daysBack: 1 });
  await buy("globe", ["GBP"]);
  await createReports(pool).refresh();
  for (let visit = 0; visit < 2; visit++) await buy("world", LATE, { daysBack: 1 });
  await createReports(pool).refresh();
  expect(await revenueOf()).toEqual({
    ...{ "0 uk globe": ["GBP 1"], "1 uk world": once(EARLY), "1 uk": ["SEK 2", "USD 2"] },
  });
});

it("keeps all currencies that an older version of the server wrote", async () => {
  await buy("world", [...EARLY, ...LATE]);
  await add("(now() at time zone 'UTC')::date", ["world"]);
  await addRevenue("(now() at time zone 'UTC')::date", "world", [...EARLY, ...LATE]);
  await buy("world", ["ZAR"]);
  await createReports(pool).refresh();
  expect(await revenueOf()).toEqual({
    ...{ "0 uk world": once([...EARLY, ...LATE]), "0 uk": ["ZAR 1"] },
  });
});

it("lets the deletion of a store wait only for the count of the same store", async () => {
  const [counted, other] = [store, await newStore()];
  await save(counted, ["hat"]);
  await createReports(pool).refresh();
  await save(counted, ["hat"]);
  await save(other, ["hat", "hat"]);
  const catalog = createCatalog(pool);
  const lines: string[] = [];
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select from search_total where store_id = $1 for update", [counted]);
    const counting = createReports(pool, { log: (line) => lines.push(line) }).refresh();
    await waitFor(1, "wait_event_type = 'Lock'");
    await catalog.deleteStore(other);
    expect((await catalog.listStores()).map(({ id }) => id)).toEqual([counted]);

    const deletion = catalog.deleteStore(counted);
    await waitFor(2, "wait_event_type = 'Lock'");
    await client.query("commit");
    await Promise.all([counting, deletion]);
  } finally {
    client.release();
  }
  expect(lines).toEqual([]);
  expect(await catalog.listStores()).toEqual([]);
});

it("does not let the removal of a product wait for a count", async () => {
  await save(store, ["slow"]);
  const accept = await onInsert("slow", "perform pg_sleep(2)");
  try {
    const counting = createReports(pool).refresh();
    await waitFor(1, "wait_event = 'PgSleep'");
    await createCatalog(pool).forStore(store).removeProducts(["1"]);
    await waitFor(1, "wait_event = 'PgSleep'");
    await counting;
  } finally {
    await accept();
  }
  expect(await countsOf(store)).toEqual(["0 slow 1 0 0"]);
});

it("counts a store also during a removal of its products", async () => {
  await save(store, ["hat"]);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await createCatalog(pool).forStore(store, client).removeProducts(["1"]);
    const counting = createReports(pool).refresh();
    await Promise.race([counting, waitFor(1, "wait_event_type = 'Lock'")]);
    await client.query("commit");
    await counting;
  } finally {
    client.release();
  }
  expect(await countsOf(store)).toEqual(["0 hat 1 0 0"]);
});

/** Moves the events of today, and what the server knows about this day, some days back. */
async function moveBack(storeId: StoreId, days: number) {
  await pool.query(
    `update event set at = at - $2 * interval '1 day'
     where store_id = $1 and at >= (now() at time zone 'UTC')::date::timestamp at time zone 'UTC'`,
    [storeId, days],
  );
  await pool.query(
    `update event_day set day = day - $2::int, counted_at = counted_at - $2 * interval '1 day'
     where store_id = $1 and day = (now() at time zone 'UTC')::date`,
    [storeId, days],
  );
}

it("counts each day again that an older server did not mark as counted", async () => {
  for (const days of [5, 4, 3, 2, 0]) {
    await save(store, ["hat"]);
    if (days > 0) await moveBack(store, days);
  }
  // The older server counted the last day. It did not count two others, because this store then failed.
  await add("(now() at time zone 'UTC')::date - 5", ["hat"], { searches: 1 });
  await add("(now() at time zone 'UTC')::date - 2", ["hat"], { searches: 1 });
  await add("(now() at time zone 'UTC')::date", ["hat"], { searches: 1 });
  expect(await findLateReports(pool)).toEqual(new Set([store]));
  await createReports(pool).refresh();
  expect(await countsOf(store)).toEqual([0, 2, 3, 4, 5].map((day) => `${day} hat 1 0 0`));
  expect(await findLateReports(pool)).toEqual(new Set());
});

it("does not read the earlier days again for a store without new searches", async () => {
  const events = createEvents(pool, 1000);
  const visit = { session: randomUUID(), market: "uk" };
  const saveCart = () =>
    events.save(store, visit, [{ id: randomUUID(), type: "cart", product: "1", quantity: 1 }]);
  await saveCart();
  await moveBack(store, 3);
  await saveCart();
  await createReports(pool).refresh();
  // No server saves such an event. It only shows which days the next count reads.
  const old = searchFor("old");
  await events.save(store, visit, [old]);
  await pool.query("update event set at = at - interval '3 days' where id = $1", [old.id]);
  await createReports(pool).refresh();
  const { rows } = await pool.query("select from search_total where text = 'old'");
  expect(rows).toEqual([]);

  await save(store, ["hat"]);
  await createReports(pool).refresh();
  const today = new Date().toISOString().slice(0, 10);
  const report = await createReports(pool).read(store, { from: today, to: today, limit: 10 });
  expect([report.total.searches, report.texts.map(({ text }) => text)]).toEqual([1, ["hat"]]);
});

it("counts a new store with many events before PostgreSQL knows about them", async () => {
  await save(await newStore(), named(1, 100));
  await pool.query("analyze event");
  // Visits with two searches, a click, a cart and an order. A comparison of each search with each
  // order would need a much longer time than the limit.
  await pool.query(
    `insert into event (store_id, id, line, session, market_id, type, text, total, search_id,
                        position, product_id, quantity, amount, currency, at)
     select $1, md5(visit || '/' || step)::uuid, 0, md5(visit::text)::uuid, 'uk',
            (array['search', 'search', 'click', 'cart', 'order'])[step],
            case when step <= 2 then 'text ' || visit % 50 || '/' || step end,
            case when step <= 2 then 1 end,
            case when step = 3 then md5(visit || '/1')::uuid end, case when step = 3 then 1 end,
            case when step > 2 then '1' end, case when step > 3 then 1 end,
            case when step = 5 then 2 end, case when step = 5 then 'GBP' end,
            now() + step * interval '1 millisecond'
     from generate_series(1, 12000) as visit cross join generate_series(1, 5) as step`,
    [store],
  );
  const lines: string[] = [];
  await createReports(pool, { log: (line) => lines.push(line), maxCountMs: 10_000 }).refresh();
  expect(lines).toEqual([]);
  const { rows } = await pool.query(
    `select sum(searches)::int as searches, sum(ordered)::int as ordered,
            (select sum(amount)::int from search_revenue where store_id = $1) as amount
     from search_total where store_id = $1`,
    [store],
  );
  expect(rows).toEqual([{ searches: 24_000, ordered: 12_000, amount: 24_000 }]);
});

it("deletes the totals that are too old, also when each count fails", async () => {
  await save(store, ["bad"]);
  await add("(now() at time zone 'UTC')::date - interval '26 months'", ["ancient"]);
  const accept = await onInsert("bad", "raise exception 'bad'");
  try {
    await createReports(pool).refresh();
  } finally {
    await accept();
  }
  expect(await countsOf(store)).toEqual([]);
});

it("finds a store whose events wait for a count, and not one without new events", async () => {
  const [late, quiet, over] = [store, await newStore(), await newStore()];
  await save(late, ["hat"]);
  await save(over, ["hat"]);
  expect(await findLateReports(pool), "the next count is in some minutes").toEqual(new Set());
  const lastCount = (storeId: StoreId, day: string, at: string) =>
    pool.query(`update event_day set day = ${day}, counted_at = ${at} where store_id = $1`, [
      storeId,
    ]);
  const today = "(now() at time zone 'UTC')::date";
  await lastCount(late, today, "now() - interval '61 minutes'");
  // The last count of this day was after its end.
  await lastCount(over, `${today} - 5`, `(${today} - 4)::timestamp at time zone 'UTC'`);
  expect(await findLateReports(pool)).toEqual(new Set([late]));
  await lastCount(
    over,
    `${today} - 5`,
    `(${today} - 4)::timestamp at time zone 'UTC' - interval '1 s'`,
  );
  expect(await findLateReports(pool)).toEqual(new Set([late, over]));
  await createReports(pool).refresh();
  expect(await findLateReports(pool)).toEqual(new Set());
  expect(await countsOf(quiet)).toEqual([]);
});

it("gives the connection back with the usual settings", async () => {
  // The next work of the server uses the same connection.
  const single = new Pool({ connectionString: database.url, max: 1 });
  try {
    await createEvents(single, 10).save(store, { session: randomUUID(), market: "uk" }, [
      { id: randomUUID(), type: "search", text: "lamp", locale: "en", total: 1 },
    ]);
    const settings = async () =>
      (
        await single.query(
          "select name, setting from pg_settings where name in ('enable_nestloop', 'statement_timeout')",
        )
      ).rows;
    const before = await settings();
    await createReports(single, { log: () => {} }).refresh();
    expect(await numbersOf()).toHaveLength(1);
    expect(await settings()).toEqual(before);
  } finally {
    await single.end();
  }
});
