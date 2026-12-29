// The reports of one store do not wait for the count of a different store.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { avoidMidnight } from "./midnight.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

const TEST_MS = 60_000;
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

beforeAll(async () => {
  let engine: { url: string };
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
  // The test decides which store has a fault, and what the fault does.
  await database.run(
    `create table fault (store_id uuid, sleep_s int);
     create function fail() returns trigger language plpgsql as $$
     declare seconds int;
     begin
       select sleep_s into seconds from fault where store_id = new.store_id;
       if not found then return new; end if;
       perform pg_sleep(seconds);
       raise exception 'the text %', new.text;
     end $$;
     create trigger fail before insert on search_total for each row execute function fail()`,
  );
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});
beforeEach(async () => {
  await avoidMidnight(TEST_MS);
  await database.run("delete from fault");
}, 2 * TEST_MS);

async function newShop() {
  const shop = await installShop(server, shopify, `reports-${++shops}.myshopify.com`, STORE);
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

/** Each search is a different visit. */
async function search(shop: Shop, count: number) {
  for (let sent = 0; sent < count; sent++) {
    const event = { id: randomUUID(), type: "search", text: "secret lamp", locale: "en", total: 1 };
    const body = { consent: true, session: randomUUID(), country: "GB", events: [event] };
    expect((await shop.send("POST", "events", body)).status).toBe(204);
  }
}
async function searchesOf(shop: Shop) {
  const answer = await shop.send("GET", "reports/searches");
  return ((await answer.json()) as { total: { searches: number } }).total.searches;
}
/** The server counts at its start. */
async function restart() {
  await server.crash();
  // PostgreSQL can continue the work of a client that is away, and only then removes its locks.
  await database.run(
    `select pg_terminate_backend(pid) from pg_stat_activity
     where backend_type = 'client backend' and pid <> pg_backend_pid()`,
  );
  await server.start();
}
const waitForSearches = (shop: Shop, count: number) =>
  vi.waitFor(async () => expect(await searchesOf(shop)).toBe(count), {
    timeout: 15_000,
    interval: 100,
  });

it("counts the other stores when the count of one store fails", { timeout: TEST_MS }, async () => {
  const [first, bad, last] = await Promise.all([newShop(), newShop(), newShop()]);
  await search(first, 1);
  await search(bad, 2);
  await search(last, 3);
  await database.run(`insert into fault values ('${bad.id}', 0)`);
  const logged = server.log.length;
  await restart();
  await waitForSearches(first, 1);
  await waitForSearches(last, 3);
  expect(await searchesOf(bad)).toBe(0);

  const lines = server.log.slice(logged).split("\n");
  const about = lines.filter((line) => line.includes(bad.id));
  expect(about).toHaveLength(1);
  // The code of PostgreSQL for an exception.
  expect(about[0]).toContain("P0001");
  expect(server.log).not.toContain("secret lamp");
  expect(server.log).not.toContain("the text");

  // The next count has all events, and each of them one time.
  await database.run("delete from fault");
  await search(bad, 1);
  await restart();
  await waitForSearches(bad, 3);
  expect([await searchesOf(first), await searchesOf(last)]).toEqual([1, 3]);
});

it("counts the other stores before a store that needs a long time", {
  timeout: TEST_MS,
}, async () => {
  const [slow, other] = await Promise.all([newShop(), newShop()]);
  await search(slow, 5);
  await search(other, 1);
  await database.run(`insert into fault values ('${slow.id}', 1000)`);
  await restart();
  const isSlow = `select count(*) from pg_stat_activity where wait_event = 'PgSleep'`;
  await vi.waitFor(async () => expect(await database.run(isSlow)).toBe("1"), 15_000);
  expect(await searchesOf(other)).toBe(1);
  expect(await searchesOf(slow)).toBe(0);

  // The server stops in the middle of the count.
  await database.run("delete from fault");
  await restart();
  await waitForSearches(slow, 5);
  expect(await searchesOf(other)).toBe(1);
});

it("shows the operator which store has old reports", { timeout: TEST_MS }, async () => {
  const [bad, good, quiet] = await Promise.all([newShop(), newShop(), newShop()]);
  await search(bad, 1);
  await search(good, 1);
  const problems = async () => {
    const { output } = await server.listStores();
    return [bad, good, quiet].map(({ id }) => output.includes(`${id}: `));
  };
  expect(await problems(), "the next count is in some minutes").toEqual([false, false, false]);

  await database.run(`insert into fault values ('${bad.id}', 0)`);
  // As if the last count was 2 hours ago.
  await database.run("update event_day set counted_at = counted_at - interval '2 hours'");
  await restart();
  await vi.waitFor(async () => expect(await problems()).toEqual([true, false, false]), 15_000);
  const { code, output } = await server.listStores();
  expect(code).toBe(1);
  expect(output).toMatch(new RegExp(`${bad.id}: .*reports.*\n +First step: .*log`));
  expect(output).not.toContain("secret lamp");

  await database.run("delete from fault");
  await restart();
  await vi.waitFor(async () => expect(await problems()).toEqual([false, false, false]), 15_000);
});
