// False events cannot fill the disk of the server: each store has a maximum number for one day.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { avoidMidnight } from "./midnight.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

const TEST_MS = 60_000;
const LIMIT = 1000;
/** The largest request. */
const REQUEST = 200;
const DAY_S = 86_400;
const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [{ id: 1, title: "Snow shovel" }],
  collections: [],
};

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shops = 0;
let shoppers = 0;

beforeAll(async () => {
  let engine: { url: string };
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
    MAX_EVENTS_PER_DAY: String(LIMIT),
  });
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

beforeEach(() => avoidMidnight(TEST_MS), 2 * TEST_MS);

async function newShop() {
  const shop = await installShop(server, shopify, `limits-${++shops}.myshopify.com`, STORE);
  // A store without products also gives 200. An event needs the markets, which come before the products.
  await vi.waitFor(async () => expect((await shop.get("search", { q: "snow" })).total).toBe(1), {
    timeout: 30_000,
    interval: 200,
  });
  const id = await database.run(
    `select store_id from shopify_shop where domain = '${shop.domain}'`,
  );
  return { ...shop, id: id.trim() };
}

const newAddress = () => `10.4.${++shoppers >> 8}.${shoppers & 255}`;

/** Sends one order for each 100 lines. By default, each request comes from a different shopper. */
function send(shop: Shop, lines: number, address = newAddress()) {
  const line = { product: "1", quantity: 1, amount: "1" };
  const events = Array.from({ length: Math.ceil(lines / 100) }, (_, at) => ({
    ...{ id: randomUUID(), type: "order", currency: "GBP" },
    products: Array.from({ length: Math.min(100, lines - at * 100) }, () => line),
  }));
  return fetch(`${server.url}/v1/events?key=${shop.publicKey}`, {
    method: "POST",
    headers: { "x-forwarded-for": address },
    body: JSON.stringify({ consent: true, session: randomUUID(), country: "GB", events }),
  });
}
async function fill(shop: Shop) {
  for (let sent = 0; sent < LIMIT; sent += REQUEST) {
    expect((await send(shop, REQUEST)).status, `after ${sent} events`).toBe(204);
  }
}
const countEvents = async (id: string) =>
  Number(await database.run(`select count(*) from event where store_id = '${id}'`));

it("refuses the events of a store above its number for one day, also after a restart", {
  timeout: TEST_MS,
}, async () => {
  const [full, other] = [await newShop(), await newShop()];
  await fill(full);
  const refuse = async () => {
    const answer = await send(full, 1);
    expect(answer.status).toBe(429);
    // The next day in UTC starts in 24 hours or less.
    const wait = Number(answer.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(DAY_S);
    expect(answer.headers.get("access-control-allow-origin")).toBe("*");
  };
  await refuse();
  await refuse();
  expect((await send(other, 1)).status, "a different store").toBe(204);
  expect((await full.search("search", { q: "snow" })).status, "a search").toBe(200);

  await server.crash();
  await server.start();
  await refuse();
  expect((await send(other, 1)).status).toBe(204);
  expect(await countEvents(full.id)).toBe(LIMIT);
  expect(await countEvents(other.id)).toBe(2);
});

it("does not let many requests at the same time go above the number", {
  timeout: TEST_MS,
}, async () => {
  const shop = await newShop();
  const answers = await Promise.all(Array.from({ length: 40 }, () => send(shop, 100)));
  expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([204, 429]));
  // The server saves some requests at the same time, and each of them can be the last one.
  expect(await countEvents(shop.id)).toBeGreaterThanOrEqual(LIMIT);
  expect(await countEvents(shop.id)).toBeLessThanOrEqual(LIMIT + 2 * 100);
});

it("deletes a store with many events while more events arrive", { timeout: TEST_MS }, async () => {
  const shop = await newShop();
  await database.run(
    `insert into event (store_id, id, line, session, market_id, type)
     select '${shop.id}', gen_random_uuid(), 0, gen_random_uuid(), 'uk', 'cart'
     from generate_series(1, 300000)`,
  );
  expect((await server.uninstall(shop.domain)).status).toBe(200);
  await database.run(
    `update shopify_installation set removed_at = now() - interval '8 days',
       confirmed_at = now() - interval '9 days' where shop = '${shop.domain}'`,
  );
  const statuses = new Set<number>();
  let isDeleted = false;
  const keepSending = async () => {
    while (!isDeleted) {
      statuses.add((await send(shop, 1)).status);
      await sleep(10);
    }
  };
  const sending = Promise.all([keepSending(), keepSending()]);
  await vi.waitFor(() => expect(statuses).toContain(204));
  // The server deletes the removed stores at its start, and then each hour. The first one continues.
  const next = await createPrimrowServer(database.url, shopify.url);
  try {
    await next.start();
    await vi.waitFor(() => expect(next.log).toMatch(`Store ${shop.id} is `), 30_000);
  } finally {
    isDeleted = true;
    await sending;
    await next.crash();
  }
  expect(next.log).toMatch(`Store ${shop.id} is deleted`);
  expect(await countEvents(shop.id)).toBe(0);
  // PostgreSQL stops one of two transactions that wait for each other. It counts this after one second.
  await sleep(1000);
  const deadlocks = "select deadlocks from pg_stat_database where datname = current_database()";
  expect(Number(await database.run(deadlocks))).toBe(0);
  // The server can refuse an event during the deletion, but it has no fault.
  expect([...statuses].filter((status) => ![204, 401, 503].includes(status))).toEqual([]);
  expect((await send(shop, 1)).status).toBe(401);
});

it("counts a second attempt only one time", { timeout: TEST_MS }, async () => {
  const shop = await newShop();
  const order = {
    ...{ id: randomUUID(), type: "order", currency: "GBP" },
    products: Array.from({ length: 100 }, () => ({ product: "1", quantity: 1, amount: "1" })),
  };
  const body = { consent: true, session: randomUUID(), country: "GB", events: [order] };
  for (let count = 0; count < 15; count++) {
    expect((await shop.send("POST", "events", body)).status).toBe(204);
  }
  expect(await countEvents(shop.id)).toBe(100);
  expect((await send(shop, REQUEST)).status).toBe(204);
});

it("gives one address only a part of the number", { timeout: TEST_MS }, async () => {
  const shop = await newShop();
  const address = "203.0.113.90";
  expect((await send(shop, REQUEST, address)).status).toBe(204);
  const answer = await send(shop, 100, address);
  expect(answer.status).toBe(429);
  // The limit for each second would permit the request in some seconds.
  expect(Number(answer.headers.get("retry-after"))).toBeGreaterThan(3600);
  expect((await send(shop, 100)).status, "a different shopper").toBe(204);
  expect(await countEvents(shop.id)).toBe(REQUEST + 100);
  expect(await database.dump()).not.toContain(address);
  expect(server.log).not.toContain(address);
});

it("gives one part of the number to all networks of a customer with IPv6", {
  timeout: TEST_MS,
}, async () => {
  const shop = await newShop();
  // A provider can give 65,536 networks to one customer. The third group is the same in all of them.
  expect((await send(shop, REQUEST, "2001:db8:90:1::1")).status).toBe(204);
  const answer = await send(shop, 100, "2001:db8:90:2::1");
  expect(answer.status).toBe(429);
  expect(Number(answer.headers.get("retry-after"))).toBeGreaterThan(3600);
  expect((await send(shop, 100, "2001:db8:91:1::1")).status, "a different customer").toBe(204);
  expect(await countEvents(shop.id)).toBe(REQUEST + 100);
});

it("tells the merchant which day is not complete", { timeout: TEST_MS }, async () => {
  const [full, good] = [await newShop(), await newShop()];
  const incomplete = async (shop: Shop) => {
    const answer = await shop.send("GET", "reports/searches");
    const { days } = (await answer.json()) as { days: { day: string; incomplete: boolean }[] };
    expect(days).toHaveLength(30);
    return days.map((day) => day.incomplete);
  };
  await fill(full);
  expect(await incomplete(full), "the last event of the day is in the number").not.toContain(true);
  expect((await send(full, 1)).status).toBe(429);
  expect((await send(good, 1)).status).toBe(204);
  expect(await incomplete(full)).toEqual([...Array(29).fill(false), true]);
  expect(await incomplete(good)).not.toContain(true);
});

it("tells the operator one time, and shows the store as a problem", {
  timeout: TEST_MS,
}, async () => {
  const [full, good] = [await newShop(), await newShop()];
  await fill(full);
  expect((await send(full, 1)).status).toBe(429);

  const { code, output } = await server.listStores();
  expect(code).toBe(1);
  expect(output).toMatch(new RegExp(`^problem +${full.id}`, "m"));
  expect(output).toMatch(new RegExp(`^good +${good.id}`, "m"));
  expect(output).toMatch(new RegExp(`${full.id}: .*events.*\n +First step: .*MAX_EVENTS_PER_DAY`));

  let memory = "";
  const messages: string[] = [];
  // Two checks after 5 minutes, and then one for each hour of a day.
  for (let count = 0; count < 26; count++) {
    const later = count < 2 ? 5 : 60;
    // Each number in the memory is a time in milliseconds.
    const older = memory.replace(/\b\d{13}\b/g, (time) => String(Number(time) - later * 60_000));
    const check = await server.listStores(["--alert"], older);
    expect(check.code, check.errors).toBe(0);
    const [first = "", ...lines] = check.output.split("\n");
    memory = first;
    messages.push(...lines.filter((line) => line.includes(full.id)));
  }
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatch(/has a problem.*events/);
  expect(messages[0]).not.toContain(full.domain);
});
