// UMA-316: a merchant sees what the shoppers search, and what each search brings.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { writeText } from "./letters.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";

const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["FR"], currency: "EUR", rate: 1.2 },
  ],
  definitions: [],
  products: [{ id: 1, title: "Snow shovel" }],
  collections: [],
};

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;
let other: Shop;

beforeAll(async () => {
  [database, shopify] = await Promise.all([startPostgres(), startFalseShopify()]);
  // A merchant can use a PostgreSQL with a different time zone. The days stay in UTC. In Cairo, one
  // day of each year starts at 01:00, because the summer time starts at midnight.
  await database.run("alter role current_user set timezone = 'Africa/Cairo'");
  server = await createPrimrowServer(database.url, shopify.url, undefined, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
  shop = await installShop(server, shopify, "reports.myshopify.com", STORE);
  other = await installShop(server, shopify, "reports-other.myshopify.com", STORE);
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

/** What the shoppers of the test do. A day is the number of days before today, in UTC. */
type Action =
  | { search: string; as: string; total?: number; partial?: boolean }
  | { click: string; product: number }
  | { cart: number }
  | { order: [product: number, amount: string][]; currency?: string };
let shoppers = 0;
const TODAY = "(now() at time zone 'UTC')::date";
/** The actions of one visit, one minute after the other. A long visit thus ends on the next day. */
async function visit(
  day: number,
  actions: Action[],
  { country = "GB", store = shop, start = "23:55" } = {},
) {
  const session = randomUUID();
  const ids = new Map<string, string>();
  const product = (id: number) => gid("Product", id);
  const events = actions.map((action) => {
    const id = randomUUID();
    if ("search" in action) {
      const { search: text, as, ...found } = action;
      ids.set(as, id);
      return { id, type: "search", text, locale: "en", ...found };
    }
    if ("click" in action) {
      const search = ids.get(action.click);
      return { id, type: "click", search, product: product(action.product), position: 1 };
    }
    if ("cart" in action) return { id, type: "cart", product: product(action.cart), quantity: 1 };
    const products = action.order.map(([one, amount]) => {
      return { product: product(one), quantity: 1, amount };
    });
    return { id, type: "order", currency: action.currency ?? "GBP", products };
  });
  for (let tries = 0; ; tries++) {
    const answer = await fetch(`${server.url}/v1/events?key=${store.publicKey}`, {
      method: "POST",
      headers: { "x-forwarded-for": `10.3.0.${++shoppers}` },
      body: JSON.stringify({ consent: true, session, country, events }),
    });
    if (answer.status === 204) break;
    // The markets come with the import of the catalog.
    if (tries === 50) throw new Error(`The server gave ${answer.status} ${await answer.text()}`);
    await sleep(200);
  }
  for (const [minute, { id }] of events.entries()) {
    await database.run(
      `update event set at = (${TODAY} - ${day} + time '${start}' + interval '${minute} minutes') at time zone 'UTC' where id = '${id}'`,
    );
  }
}
/** One line of the shop. The other shop has lines too, and PostgreSQL gives them in no fixed order. */
const ONE_LINE = `select store_id, market_id from search_total
  where store_id = (select store_id from shopify_shop where domain = 'reports.myshopify.com') limit 1`;
const dayBefore = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

interface Numbers {
  searches: number;
  withoutResults: number;
  partial: number;
  suggestions: number;
  clicked: number;
  carted: number;
  ordered: number;
  clickRate: number | null;
  cartRate: number | null;
  conversionRate: number | null;
  revenue: { currency: string; amount: string }[];
}
interface Report {
  from: string;
  to: string;
  total: Numbers;
  days: (Numbers & { day: string })[];
  texts: (Numbers & { text: string })[];
}
const ask = (parameters: Record<string, string> = {}, store = shop) =>
  store.send("GET", `reports/searches?${new URLSearchParams(parameters)}`);
async function read(parameters?: Record<string, string>, store = shop): Promise<Report> {
  const answer = await ask(parameters, store);
  expect(answer.status).toBe(200);
  return (await answer.json()) as Report;
}

it("gives the numbers that a person counts by hand", async () => {
  // The search leads to an order of 20.50. The hat of the same order came from no search.
  await visit(3, [
    { search: "Linen Shirt", as: "a", total: 4 },
    { click: "a", product: 1 },
    { cart: 1 },
    {
      order: [
        [1, "20.50"],
        [9, "99.00"],
      ],
    },
  ]);
  // Two clicks are one search with a click. A product in the cart, but no order.
  await visit(3, [
    { search: "linen shirt", as: "a", total: 4 },
    { click: "a", product: 1 },
    { click: "a", product: 2 },
    { cart: 2 },
  ]);
  // The last click before the order gets the order. This visit also goes past midnight. It has the
  // text "linen" two times, and the order has two sizes of the shirt.
  await visit(3, [
    { search: "linen", as: "a", total: 9 },
    { click: "a", product: 1 },
    { search: "shirt", as: "b", total: 5 },
    { click: "b", product: 1 },
    { search: "linen", as: "c", total: 9 },
    { cart: 1 },
    {
      order: [
        [1, "4.00"],
        [1, "6.00"],
      ],
    },
    { click: "c", product: 1 },
  ]);
  await visit(2, [
    { search: "snowbord", as: "a", total: 0, partial: true },
    { search: "red snowbord", as: "b", total: 7, partial: true },
    { search: "ann@example.com", as: "c", total: 0 },
    { search: "bob@example.com", as: "d", total: 0 },
  ]);
  await visit(2, [{ search: "snowbord", as: "a", total: 0 }]);
  // A suggestion that the shopper opened, and an order in France.
  await visit(
    2,
    [
      { search: "linen", as: "a" },
      { click: "a", product: 1 },
      { order: [[1, "30.00"]], currency: "EUR" },
    ],
    { country: "FR" },
  );
  await visit(2, [{ search: "secret of the other store", as: "a", total: 1 }], { store: other });
  await visit(40, [{ search: "old", as: "a", total: 1 }]);

  await server.stop();
  await server.start();
  const from = dayBefore(3);
  await expect.poll(async () => (await read({ from })).total.searches, { timeout: 20_000 }).toBe(9);

  const none = {
    withoutResults: 0,
    partial: 0,
    suggestions: 0,
    clicked: 0,
    carted: 0,
    ordered: 0,
    clickRate: 0,
    cartRate: 0,
    conversionRate: 0,
    revenue: [],
  };
  const report = await read({ from });
  expect(report).toMatchObject({ from, to: dayBefore(0) });
  expect(report.total).toEqual({
    searches: 9,
    withoutResults: 4,
    partial: 1,
    suggestions: 1,
    clicked: 4,
    carted: 3,
    ordered: 2,
    clickRate: 0.4444,
    cartRate: 0.3333,
    conversionRate: 0.2222,
    revenue: [
      { currency: "EUR", amount: "30.00" },
      { currency: "GBP", amount: "30.50" },
    ],
  });
  // The two texts with an address count, but the report does not have them.
  expect(report.texts).toEqual([
    {
      ...{ text: "linen shirt", searches: 2, withoutResults: 0, partial: 0, suggestions: 0 },
      ...{ clicked: 2, carted: 2, ordered: 1, clickRate: 1, cartRate: 1, conversionRate: 0.5 },
      revenue: [{ currency: "GBP", amount: "20.50" }],
    },
    { ...none, text: "snowbord", searches: 2, withoutResults: 2 },
    {
      ...{ ...none, text: "linen", searches: 1, suggestions: 1, clicked: 1, clickRate: 1 },
      revenue: [{ currency: "EUR", amount: "30.00" }],
    },
    { ...none, text: "red snowbord", searches: 1, partial: 1 },
    {
      ...{ text: "shirt", searches: 1, withoutResults: 0, partial: 0, suggestions: 0 },
      ...{ clicked: 1, carted: 1, ordered: 1, clickRate: 1, cartRate: 1, conversionRate: 1 },
      revenue: [{ currency: "GBP", amount: "10.00" }],
    },
  ]);
  // The order after midnight counts for the day of its search.
  expect(report.days.map(({ day, searches, ordered }) => [day, searches, ordered])).toEqual([
    [dayBefore(3), 4, 2],
    [dayBefore(2), 5, 0],
    [dayBefore(1), 0, 0],
    [dayBefore(0), 0, 0],
  ]);
  const sum = (name: "searches" | "clicked" | "carted" | "ordered") =>
    report.days.reduce((all, day) => all + day[name], 0);
  expect(sum("clicked")).toBe(4);
  expect(sum("carted")).toBe(3);
});

it("selects the days, a market and the searches without results", async () => {
  const one = await read({ from: dayBefore(2), to: dayBefore(2), market: gid("Market", 1) });
  expect(one.days).toHaveLength(1);
  expect(one.total).toMatchObject({ suggestions: 0, revenue: [] });
  const france = await read({ from: dayBefore(3), market: gid("Market", 2) });
  expect(france.total).toMatchObject({ searches: 0, suggestions: 1, clickRate: null });
  expect(france.texts.map(({ text }) => text)).toEqual(["linen"]);

  const from = dayBefore(3);
  const nothing = await read({ from, only: "withoutResults" });
  expect(nothing.texts.map(({ text }) => text)).toEqual(["snowbord"]);
  expect((await read({ from, limit: "1" })).texts).toHaveLength(1);
  // Without a day, the report has the last 30 days with today.
  const usual = await read();
  expect([usual.from, usual.to, usual.days.length]).toEqual([dayBefore(29), dayBefore(0), 30]);
  expect(usual.texts.map(({ text }) => text)).not.toContain("old");
  expect((await read({ from: dayBefore(40) })).texts.map(({ text }) => text)).toContain("old");
});

it("gives a store only its own numbers", async () => {
  const { total, texts } = await read({ from: dayBefore(3) }, other);
  expect(total.searches).toBe(1);
  expect(texts.map(({ text }) => text)).toEqual(["secret of the other store"]);
  const publicly = await other.send("GET", "reports/searches", undefined, other.publicKey);
  expect(publicly.status).toBe(403);
});

it("refuses days that are not correct", async () => {
  for (const parameters of [
    { from: "yesterday" },
    { from: "2026-02-30" },
    { from: dayBefore(1), to: dayBefore(2) },
    { from: "2001-01-01" },
    { to: "0000-01-10" },
    { to: "0001-01-10" },
    { market: "\0" },
    { only: "clicks" },
    { limit: "0" },
    { limit: "1001" },
  ]) {
    expect((await ask(parameters as Record<string, string>)).status).toBe(400);
  }
});

it("counts an order that comes after the first count", async () => {
  // The day of the search is over.
  await visit(0, [{ search: "today", as: "a", total: 1 }]);
  await visit(1, [
    { search: "late", as: "a", total: 1 },
    { click: "a", product: 1 },
  ]);
  const order = () =>
    database.run(
      `insert into event (store_id, id, line, session, market_id, type, product_id, quantity, amount, currency, at)
       select store_id, gen_random_uuid(), 0, session, market_id, 'order', product_id, 1, 5.10, 'GBP', at
       from event where type = 'click' and session = (select session from event where text = 'late')`,
    );
  const late = async () => {
    const { texts } = await read({ from: dayBefore(1) });
    const { ordered, revenue } = texts.find(({ text }) => text === "late") ?? {};
    return [ordered, revenue?.[0]?.amount];
  };
  for (const [ordered, amount] of [
    [0, undefined],
    [1, "5.10"],
    [1, "10.20"],
  ]) {
    if (amount) await order();
    await server.stop();
    await server.start();
    await expect.poll(late, { timeout: 10_000 }).toEqual([ordered, amount]);
  }
}, 40_000);

it("gives a text its revenue in ten currencies each day, and the total in all of them", async () => {
  const codes = [
    "AUD",
    "CAD",
    "CHF",
    "DKK",
    "EUR",
    "GBP",
    "JPY",
    "NOK",
    "NZD",
    "PLN",
    "SEK",
    "USD",
  ];
  const order = (currency: string): Action => ({ order: [[1, "2.00"]], currency });
  const found: Action[] = [
    { search: "world", as: "a", total: 1 },
    { click: "a", product: 1 },
  ];
  await visit(1, [...found, ...codes.map(order)], { store: other, start: "20:00" });
  // The last currency in the alphabet has the most orders.
  await visit(1, [...found, order("USD"), order("USD")], { store: other, start: "21:00" });
  const revenue = async () => {
    const { total, texts } = await read({ from: dayBefore(1), to: dayBefore(1) }, other);
    const today = await read({ from: dayBefore(0) }, other);
    return {
      total: total.revenue,
      world: texts.find(({ text }) => text === "world")?.revenue,
      today: today.total.searches,
    };
  };
  const amounts = codes.map((currency) => ({
    currency,
    amount: currency === "USD" ? "6.00" : "2.00",
  }));
  const world = amounts.filter(({ currency }) => !["PLN", "SEK"].includes(currency));
  for (const today of [0, 1]) {
    // The next count also reads the day before again.
    if (today) {
      await visit(0, [{ search: "next", as: "a", total: 1 }], { store: other, start: "00:00" });
    }
    await server.stop();
    await server.start();
    await expect.poll(revenue, { timeout: 10_000 }).toEqual({ total: amounts, world, today });
  }
}, 40_000);

it("gives the same numbers after each count, also with a visit of a robot", async () => {
  const count = async () => {
    await server.stop();
    await server.start();
    await expect
      .poll(() => database.run("select count(*) from search_total where text = 'ancient'"), {
        timeout: 15_000,
      })
      .toBe("0");
  };
  // The server deletes this total at the end of a count.
  const addMarker = () =>
    database.run(
      `insert into search_total (store_id, day, market_id, text, searches)
       select store_id, ${TODAY} - interval '26 months', market_id, 'ancient', 1
       from event limit 1`,
    );
  // The first count sees all days.
  await database.run("delete from search_total");
  for (const day of [0, 1, 2]) {
    for (const start of ["01:00", "23:00"]) {
      await visit(day, [{ search: "each day", as: "a", total: 1 }], { start });
    }
  }
  await visit(1, [
    { search: "robot", as: "a", total: 1 },
    { click: "a", product: 1 },
  ]);
  // A program can send many events with one visit. The time must not grow with their square.
  await database.run(
    `insert into event (store_id, id, line, session, market_id, type, product_id, search_id, quantity, at)
     select store_id, gen_random_uuid(), 0, session, market_id,
            case when n % 2 = 0 then 'click' else 'cart' end, product_id, search_id, 1,
            at + n * interval '1 millisecond'
     from event, generate_series(1, 20000) as n where type = 'click' and search_id =
       (select id from event where text = 'robot')`,
  );
  const numbers = async () => {
    const { texts } = await read({ from: dayBefore(2) });
    const of = (one: string) => texts.find(({ text }) => text === one);
    return [of("each day")?.searches, of("robot")?.searches, of("robot")?.carted];
  };
  for (let run = 0; run < 3; run++) {
    await addMarker();
    await count();
    expect(await numbers()).toEqual([6, 1, 1]);
  }
}, 60_000);

it("keeps the totals after the events are away, but not for more than 25 months", async () => {
  const totals = async () => Number(await database.run("select count(*) from search_total"));
  const before = await read({ from: dayBefore(3) });
  await database.run("delete from event");
  await database.run(
    `insert into search_total (store_id, day, market_id, text, searches)
     select store_id, ${TODAY} - interval '26 months', market_id, 'ancient', 1
     from search_total limit 1`,
  );
  const count = await totals();
  await server.stop();
  await server.start();
  await expect.poll(totals, { timeout: 10_000 }).toBe(count - 1);
  expect(await read({ from: dayBefore(3) })).toEqual(before);
});

it("does not count a day again when a part of its events is away", async () => {
  await database.run("delete from event");
  // The last search was 90 days ago. One of its 100 events is not deleted yet.
  const last = "now() - interval '90 days' + interval '10 minutes'";
  await database.run(
    `with one as (${ONE_LINE}), gone as (
       delete from search_total
     ), kept as (
       insert into event (store_id, id, line, session, market_id, type, text, total, at)
       select store_id, gen_random_uuid(), 0, gen_random_uuid(), market_id, 'search', 'rest', 1, ${last}
       from one
     )
     insert into search_total (store_id, day, market_id, text, searches)
     select store_id, (${last}) at time zone 'UTC', market_id, 'rest', 100 from one
     union all
     select store_id, ${TODAY} - interval '26 months', market_id, 'ancient', 1 from one`,
  );
  await server.stop();
  await server.start();
  const totals = () => database.run("select string_agg(text || searches, ' ') from search_total");
  await expect.poll(totals, { timeout: 10_000 }).toBe("rest100");
});

it("shows each day also when the clock of the database changes", async () => {
  await database.run(
    `insert into search_total (store_id, day, market_id, text, searches)
     select store_id, ${TODAY} - n, market_id, 'clock', 1
     from (${ONE_LINE}) as one, generate_series(1, 700) as n`,
  );
  const { total, days } = await read({ from: dayBefore(700), to: dayBefore(1) });
  expect(days).toHaveLength(700);
  expect(days.filter(({ searches }) => searches === 0)).toEqual([]);
  expect(total.searches).toBe(days.reduce((all, day) => all + day.searches, 0));
});

it("keeps only the most used texts of a month after its events are away", async () => {
  await database.run("delete from search_total");
  // The month before the last 90 days is complete, and the one 60 days ago is not.
  const [old, recent] = [125, 60].map(
    (days) => `date_trunc('month', (${TODAY} - ${days})::timestamp)::date`,
  );
  /** Text 1 has the most uses. Each text has 28 lines, and one more for its revenue. */
  const addMonth = async (domain: string, month: string | undefined, texts: number) => {
    const lines = `from shopify_shop, generate_series(1, ${texts}) as n
      cross join lateral (select 'text ' || lpad(n::text, 5, '0') as text) as named`;
    const market = `'${gid("Market", 1)}'`;
    await database.run(
      `insert into search_total (store_id, day, market_id, text, searches, without_results, clicked)
       select store_id, ${month} + d, ${market}, text, 5 + ${texts} - n, 1, 2
       ${lines} cross join generate_series(0, 27) as d where domain = '${domain}';
       insert into search_revenue (store_id, day, market_id, text, currency, amount)
       select store_id, ${month}, ${market}, text, 'GBP', 1.5 ${lines} where domain = '${domain}'`,
    );
  };
  await addMonth("reports.myshopify.com", old, 4000);
  await addMonth("reports.myshopify.com", recent, 4000);
  await addMonth("reports-other.myshopify.com", old, 10);
  const day = async (month: string | undefined, plus: number) =>
    (await database.run(`select to_char(${month} + ${plus}, 'YYYY-MM-DD')`)).trim();
  const month = { from: await day(old, 0), to: await day(old, 27), limit: "1000" };
  const all = { from: dayBefore(200), limit: "1000" };
  const readAll = () => Promise.all([read(month), read(all), read(all, other)]);
  const before = await readAll();
  expect(before[0].total.revenue).toEqual([{ currency: "GBP", amount: "6000.0" }]);

  const countTexts = async (start: string | undefined) =>
    Number(
      await database.run(
        `select count(distinct text) from search_total
         where store_id = (select store_id from shopify_shop where domain = 'reports.myshopify.com')
           and day between ${start} and ${start} + 27 and text <> ''`,
      ),
    );
  const restart = async () => {
    await server.stop();
    await server.start();
  };
  await restart();
  // A store can have 100,000 lines with a text for one month, and each text here has 29.
  const kept = Math.floor(100_000 / 29);
  await expect.poll(() => countTexts(old), { timeout: 30_000 }).toBe(kept);
  expect(await countTexts(recent)).toBe(4000);
  expect(await readAll(), "all numbers and the most used texts").toEqual(before);
  const last = await database.run(`select max(text) from search_total where day < ${recent}`);
  expect(last.trim()).toBe(`text 0${kept}`);

  // A second run changes nothing.
  await database.run(`delete from search_total where day >= ${TODAY}`);
  await restart();
  await sleep(2000);
  expect(await countTexts(old)).toBe(kept);
  expect(await readAll()).toEqual(before);
}, 120_000);

it("forgets a rare text after its events are away, but keeps its numbers", async () => {
  await database.run("delete from search_total");
  const [britain, france] = [gid("Market", 1), gid("Market", 2)];
  type Total = [number, string, string, number, string?, string?];
  const add = async (domain: string, totals: Total[]) => {
    for (const [day, market, text, count, amount, currency = "GBP"] of totals) {
      const place = `(select store_id from shopify_shop where domain = '${domain}'),
        ${TODAY} - ${day}, '${market}', '${text}'`;
      // Also the other numbers, because each one must move to its own place.
      const numbers = [count, 2, 3, 0, 4, 5, 6].join(", ");
      await database.run(`insert into search_total values (${place}, ${numbers})`);
      if (!amount) continue;
      await database.run(`insert into search_revenue values (${place}, '${currency}', ${amount})`);
    }
  };
  await add("reports.myshopify.com", [
    // 4 searches in 2 markets and on 2 days.
    [91, britain, "ann smith", 2, "10.50"],
    [91, france, "ann smith", 1],
    [200, britain, "ann smith", 1, "1"],
    [91, france, "eve smith", 1, "8", "EUR"],
    // It is rare in each market, but not in all of them together.
    [91, britain, "silk", 3],
    [91, france, "silk", 2],
    // One day can have more than one rare text, and searches without a text.
    [91, britain, "bob smith", 1, "20"],
    [91, britain, "", 7, "5"],
    // The new days also count for the number of the searches.
    [91, britain, "linen", 2, "3"],
    [1, britain, "linen", 3],
    [90, britain, "carol smith", 1],
    [91, britain, "in two stores", 3],
    // The new day of a rare text stays until its events are away.
    [91, britain, "new again", 1],
    [2, britain, "new again", 1],
  ]);
  // Each store has its own rare texts.
  await add("reports-other.myshopify.com", [
    [91, britain, "in two stores", 3],
    [91, britain, "linen", 1],
  ]);
  // A suggestion is also a use of the text.
  await add("reports.myshopify.com", [[91, britain, "wool", 3]]);
  await database.run("update search_total set suggestions = 2 where text in ('wool', 'bob smith')");
  const from = dayBefore(300);
  const [before, days] = [
    await read({ from }),
    await read({ from: dayBefore(91), to: dayBefore(91) }),
  ];

  const restart = async () => {
    await server.stop();
    await server.start();
  };
  await restart();
  const texts = async (store = shop) => (await read({ from }, store)).texts.map(({ text }) => text);
  const left = ["linen", "silk", "wool", "carol smith", "new again"];
  await expect.poll(() => texts(), { timeout: 10_000 }).toEqual(left);
  // The server cleans one store after the other.
  await expect.poll(() => texts(other), { timeout: 10_000 }).toEqual([]);
  const { texts: _, ...after } = await read({ from });
  expect(after).toMatchObject({ total: before.total, days: before.days });
  expect((await read({ from: dayBefore(91), to: dayBefore(91) })).total).toEqual(days.total);
  expect((await read({ from, market: france })).total.searches).toBe(4);
  expect(days.total.revenue).toEqual([
    { currency: "EUR", amount: "8" },
    { currency: "GBP", amount: "38.50" },
  ]);

  // A second run changes nothing.
  await add("reports.myshopify.com", [[92, britain, "dan smith", 1]]);
  await restart();
  await expect.poll(() => texts(), { timeout: 10_000 }).toEqual(left);
  expect((await read({ from: dayBefore(91), to: dayBefore(91) })).total).toEqual(days.total);
});

it("counts texts in all scripts as fast as English ones", async () => {
  // This also waits for the markets of the store.
  const words = ["zebra", "english", "ärmel"];
  await visit(
    0,
    words.map((search) => ({ search, as: search, total: 1 })),
    { store: other },
  );
  const session = randomUUID();
  for (let first = 0; first < 300; first += 10) {
    const events = Array.from({ length: 10 }, (_, at) => {
      const [id, product] = [randomUUID(), writeText(1000 + first + at)];
      return [
        { id, type: "search", text: writeText(first + at), locale: "en", total: 1 },
        { id: randomUUID(), type: "click", search: id, product, position: 1 },
      ];
    }).flat();
    const answer = await fetch(`${server.url}/v1/events?key=${other.publicKey}`, {
      method: "POST",
      headers: { "x-forwarded-for": `10.3.0.${++shoppers}` },
      body: JSON.stringify({ consent: true, session, country: "GB", events }),
    });
    expect(answer.status).toBe(204);
  }
  await server.stop();
  await server.start();
  const today = { from: dayBefore(0), limit: "1000" };
  const isCounted = async () => (await read(today, other)).total.clicked;
  await expect.poll(isCounted, { timeout: 10_000 }).toBe(300);
  const texts = (await read(today, other)).texts.map(({ text }) => text);
  expect(texts).toHaveLength(303);
  // A person reads this list, so equal numbers have the order of a dictionary.
  expect(texts.filter((text) => words.includes(text))).toEqual(["ärmel", "english", "zebra"]);
}, 40_000);
