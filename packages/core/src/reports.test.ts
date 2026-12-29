import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { avoidMidnight } from "../../../tests/acceptance/midnight.ts";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { createCatalog, createEvents, createReports, migrate, type StoreId } from "./index.ts";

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
    `insert into search_total (store_id, day, market_id, text, searches, suggestions)
     select $1, ${day}, 'uk', text, $3, $4 from unnest($2::text[]) as text`,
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
    `select day::text, null as currency, sum(searches) as a, sum(suggestions) as b
     from search_total where store_id = $1 group by 1
     union all
     select day::text, currency, sum(amount), null from search_revenue where store_id = $1 group by 1, 2
     order by 1, 2, 3`,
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
