// UMA-381: the operator learns which store has a problem before its merchant finds it.
import { existsSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Catalog, CatalogDriver } from "./catalog-driver.ts";
import { startOpenSearch, type TestEngine } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import type { SearchDriver, SearchTools } from "./search-driver.ts";
import type { TimeDriver } from "./shopify-collections.test.ts";
import type { ShopifyDriver } from "./shopify-import.test.ts";
import { type FalseShop, type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

const TEST_MS = 120_000;
const MINUTE = 60_000;

let database: TestDatabase;
let engine: TestEngine;
let shopify: FalseShopify;
let server: PrimrowServer;
let catalog: Catalog;
let search: SearchTools;
let driver: ShopifyDriver & TimeDriver;

async function load<T>(path: string): Promise<T> {
  const file = new URL(`../../packages/${path}/src/acceptance-driver.ts`, import.meta.url);
  if (!existsSync(file)) throw new Error(`The part does not exist: no packages/${path}`);
  return (await import(file.href)).driver;
}

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    startOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url);
  await server.start();
  driver = await load<ShopifyDriver & TimeDriver>("shopify");
  catalog = await (await load<CatalogDriver>("core")).open(database.url);
  search = await (await load<SearchDriver>("search")).open({
    database: database.url,
    engine: engine.url,
  });
}, 300_000); // The first run can download the images.

afterAll(async () => {
  await Promise.all([catalog?.close(), search?.close(), server?.crash(), shopify?.close()]);
  await Promise.all([database?.stop(), engine?.stop()]);
});

beforeEach(async () => {
  memory = "";
  // A test that failed can leave the server stopped, and the next test must not fail because of it.
  const isStopped = await fetch(`${server.url}/healthz`).then(
    () => false,
    () => true,
  );
  if (isStopped) await server.start();
});

const waitUntil = (description: string, isTrue: () => Promise<boolean>, timeout = 30_000) =>
  vi.waitFor(async () => expect(await isTrue().catch(() => false), description).toBe(true), {
    timeout,
    interval: 100,
  });

const importState = async (domain: string) =>
  ((await (await server.readImport(domain)).json()) as { state: string }).state;

let shopCount = 0;
/** Installs the app on a new shop, and does not wait for its import. */
async function installShop(changes: Partial<TestStore> = {}, faults: Partial<FalseShop> = {}) {
  const domain = `private-name-${++shopCount}.myshopify.com`;
  const shop = shopify.addShop(domain, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: "Secret lamp" }],
    collections: [{ id: 1, title: "Secret light", productIds: [1] }],
    ...changes,
  });
  Object.assign(shop, faults);
  expect((await server.openApp(domain)).status).toBe(200);
  const id = await driver.findStoreId(database.url, domain);
  const isIn = (state: string) => async () => (await importState(domain)) === state;
  return { domain, shop, id, isIn };
}

async function installGoodShop() {
  const store = await installShop();
  await waitUntil("the import is done", store.isIn("done"));
  await waitUntilReady(store.id);
  return store;
}

/**
 * Makes each time in the database older, as if the server did nothing in these minutes. The server runs
 * at the same time and can lock the tables in a different order, so this locks only one at a time.
 */
const passTime = (minutes: number) =>
  database.run(`do $$ declare each record; begin
    for each in
      select table_name, string_agg(
        format('%1$I = %1$I - interval ''${minutes} minutes''', column_name), ', '
      ) as changes
      from information_schema.columns
      where table_schema = 'public' and data_type = 'timestamp with time zone'
      group by table_name
    loop execute format('update %I set %s', each.table_name, each.changes); commit; end loop;
  end $$`);

/** The one line of the store. It starts with "good" or "problem". */
async function lineOf(id: string) {
  const { output } = await server.listStores();
  const lines = output.split("\n").filter((line) => /^(good|problem) /.test(line));
  const own = lines.filter((line) => line.includes(id));
  expect(own, output).toHaveLength(1);
  return own[0] ?? "";
}
const stateOf = async (id: string) => (await lineOf(id)).split(" ")[0];
/** A store is also good while the servers make its index, but nobody can search or change it then. */
const waitUntilReady = (id: string) =>
  vi.waitFor(async () => expect(await lineOf(id)).toMatch(/^good .* ready$/), {
    timeout: 30_000,
    interval: 100,
  });
/** A failure shows what the operator sees. */
const waitUntilGood = (id: string) =>
  vi.waitFor(async () => expect(await lineOf(id)).toMatch(/^good /), {
    timeout: 30_000,
    interval: 100,
  });

/** What the regular check wrote for itself, to know what it already told the operator. */
let memory = "";
/** All that the check can send to a different company. */
const sent: string[] = [];

/** Does the regular check, some minutes after the last one, and gives the message for the operator. */
async function check(minutesLater = 5) {
  // Each number in the memory is a time in milliseconds.
  const older = memory.replace(/\b\d{13}\b/g, (time) =>
    String(Number(time) - minutesLater * MINUTE),
  );
  const { code, output, errors } = await server.listStores(["--alert"], older);
  sent.push(output, errors);
  expect(code, errors).toBe(0);
  const [first = "", ...message] = output.split("\n");
  memory = first;
  return message.join("\n").trim();
}
/** The first check after a start waits longer, so most tests begin some time after it. */
async function startChecks() {
  for (let count = 0; count < 5; count++) await check();
}
/** The message can also be about the stores of other tests. */
const linesAbout = (message: string, id: string) =>
  message.split("\n").filter((line) => line.includes(id));

it("shows each store in one line, and the store with a problem first", {
  timeout: TEST_MS,
}, async () => {
  const good = await installGoodShop();
  const plain = await catalog.createStore({ defaultLocale: "en" });
  const bad = await installShop({}, { hasBulkAccess: false });
  await waitUntil("the import fails", bad.isIn("failed"));
  await waitUntilGood(plain);

  const { code, output } = await server.listStores();
  expect(code, "a monitor can read the result from the exit code").toBe(1);
  const lines = output.split("\n").filter((line) => /^(good|problem) /.test(line));
  expect(lines[0]).toContain(bad.id);
  expect(lines[0]).toContain(bad.domain);
  expect(lines[0]).toContain("bulk_access_denied");
  expect(output, "the first thing to do").toMatch(/First step: .*Dev Dashboard/);
  expect(await lineOf(good.id)).toMatch(new RegExp(`^good .*${good.domain}.* done `));
  expect(await stateOf(plain), "a store without a platform").toBe("good");
});

it("tells the operator one time about a problem, and one time about its end", {
  timeout: TEST_MS,
}, async () => {
  const good = await installGoodShop();
  await startChecks();
  const bad = await installShop({}, { hasBulkAccess: false });
  await waitUntil("the import fails", bad.isIn("failed"));
  await waitUntil("the index is ready", async () => (await lineOf(bad.id)).endsWith("ready"));

  expect(linesAbout(await check(), bad.id), "it can end in some minutes").toEqual([]);
  const message = await check();
  expect(linesAbout(message, bad.id), message).toHaveLength(1);
  expect(message).toContain("bulk_access_denied");
  expect(linesAbout(message, good.id)).toEqual([]);
  for (let count = 0; count < 4; count++) {
    expect(linesAbout(await check(), bad.id), "the same problem").toEqual([]);
  }

  // The import tries again each hour. While it runs, nobody knows if the problem is gone.
  bad.shop.hasBulkAccess = true;
  bad.shop.isHeld = true;
  expect((await server.openApp(bad.domain)).status).toBe(200);
  await waitUntil("a new import runs", bad.isIn("running"));
  for (let count = 0; count < 4; count++) {
    expect(linesAbout(await check(), bad.id), "an import that runs").toEqual([]);
  }

  bad.shop.isHeld = false;
  await waitUntil("the import is done", bad.isIn("done"));
  await waitUntilGood(bad.id);
  const messages: string[] = [];
  for (let count = 0; count < 5; count++) messages.push(await check());
  const lines = messages.flatMap((each) => linesAbout(each, bad.id));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/good again/);
});

it("gives no alert for a store that is correct", { timeout: TEST_MS }, async () => {
  await startChecks();
  const withoutChannel = await installGoodShop();
  const neverHadChannel = await installShop({ hasOnlineStore: false });
  await waitUntil("the import stops", neverHadChannel.isIn("failed"));
  const slow = await installShop({}, { isHeld: true });
  await waitUntil("a long first import", slow.isIn("running"));
  withoutChannel.shop.store = { ...withoutChannel.shop.store, hasOnlineStore: false };
  const added = await catalog.createStore({ defaultLocale: "en" });
  const stores = { withoutChannel, neverHadChannel, slow, added: { id: added } };

  const messages: string[] = [];
  for (const minutes of [5, 60, 180]) {
    await passTime(minutes);
    for (const { id } of Object.values(stores)) await waitUntilGood(id);
    for (let count = 0; count < 4; count++) messages.push(await check());
  }
  for (const [name, { id }] of Object.entries(stores)) {
    expect(linesAbout(messages.join("\n"), id), name).toEqual([]);
  }
  expect(await slow.isIn("running")(), "the first import still runs").toBe(true);
  slow.shop.isHeld = false;
});

it("asks the operator only about a store without access that the server does not delete", {
  timeout: TEST_MS,
}, async () => {
  const [waiting, unknown] = [await installGoodShop(), await installGoodShop()];
  for (const { domain } of [waiting, unknown]) {
    expect((await server.uninstall(domain)).status).toBe(200);
  }
  await driver.passTime(database.url, waiting.domain, 6 * 24 * 60);
  // After a restore, the server does not know if this merchant came back. scripts/server.sh does this.
  await database.run(
    `update shopify_installation set opened_at = now() where shop = '${unknown.domain}'`,
  );
  expect(await lineOf(waiting.id), "its deletion is in one day").toMatch(/^good .*app removed/);
  expect(await lineOf(unknown.id)).toMatch(/^problem .*no access/);
  const { output } = await server.listStores();
  const [, steps = ""] = output.split(`${unknown.id}: `);
  expect(steps.split("\n")[1]).toMatch(/First step: .*open the app.* delete/);

  // An older version of the server saved an uninstall without its time.
  await database.run(
    `update shopify_installation set opened_at = null, removed_at = null where shop = '${unknown.domain}'`,
  );
  expect(await lineOf(unknown.id)).toMatch(/^problem .*no access/);
});

it("tells the operator one time that a store lost its app, and when its data goes", {
  timeout: TEST_MS,
}, async () => {
  const [left, unknown] = [await installGoodShop(), await installGoodShop()];
  await startChecks();
  expect((await server.uninstall(unknown.domain)).status).toBe(200);
  // scripts/server.sh does this after a restore.
  await database.run(
    `update shopify_installation set opened_at = now() where shop = '${unknown.domain}'`,
  );
  await check();
  expect(linesAbout(await check(), unknown.id).join()).toMatch(/has a problem/);

  // Now both have the same state. For the second one, the end of its problem is not good news.
  for (const { domain } of [left, unknown]) {
    expect((await server.uninstall(domain)).status).toBe(200);
  }
  const message = await check();
  for (const { id } of [left, unknown]) {
    const [line = "", ...others] = linesAbout(message, id);
    expect(line).toContain("app removed");
    const [time = ""] = line.match(/\d{4}-\d\d-\d\dT[\d:.]+Z/) ?? [];
    const days = (Date.parse(time) - Date.now()) / (24 * 60 * MINUTE);
    expect(days, line).toBeCloseTo(7, 1);
    expect(others).toEqual([]);
  }
  const later: string[] = [];
  for (const minutes of [5, 5, 5, 60, 5, 5]) later.push(await check(minutes));
  for (const { id } of [left, unknown]) expect(linesAbout(later.join("\n"), id)).toEqual([]);
});

it("finds a store that the server did not delete one day after its time", {
  timeout: TEST_MS,
}, async () => {
  const { id, domain } = await installGoodShop();
  await startChecks();
  expect((await server.uninstall(domain)).status).toBe(200);
  expect(linesAbout(await check(), id)).toHaveLength(1);
  // The server looks for such stores at its start and then each hour, so it does not do it now.
  await driver.passTime(database.url, domain, (7 * 24 + 23) * 60);
  expect(await lineOf(id), "the next runs can delete it").toMatch(/^good .*app removed/);
  await driver.passTime(database.url, domain, 2 * 60);
  expect(await lineOf(id)).toMatch(/^problem .*app removed/);
  const { code, output } = await server.listStores();
  expect(code).toBe(1);
  expect(output.split(`${id}: `)[1]?.split("\n")[1]).toMatch(/First step: .*log of the server/);
  await check();
  const lines = linesAbout(await check(), id);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/has a problem.*not deleted/);

  await server.crash();
  await server.start();
  const isGone = async () => !(await server.listStores()).output.includes(id);
  await waitUntil("the server deletes it at its start", isGone);
  const end = linesAbout(await check(), id);
  expect(end).toHaveLength(1);
  expect(end[0]).toMatch(/is deleted/);
  expect(linesAbout(await check(), id)).toEqual([]);
});

it("finds a store whose changes do not arrive", { timeout: TEST_MS }, async () => {
  const good = await installGoodShop();
  const late = await installGoodShop();
  await startChecks();
  late.shop.throttled = Number.POSITIVE_INFINITY;
  expect(
    (await server.sendWebhook(late.domain, "products/update", { id: 1 })).status,
    "Shopify tells about a change",
  ).toBe(200);
  expect(await stateOf(late.id), "a change needs some seconds").toBe("good");

  await passTime(15);
  await waitUntilGood(good.id);
  expect(await lineOf(late.id)).toMatch(/^problem .*\b1[56] min/);
  await check();
  expect(linesAbout(await check(), late.id)).toHaveLength(1);

  late.shop.throttled = 0;
  await waitUntilGood(late.id);
});

it("finds a store that Primrow cannot compare in full, also without only its prices", {
  timeout: TEST_MS,
}, async () => {
  const [good, bad] = [await installGoodShop(), await installGoodShop()];
  // The first look at the prices starts one more import. After it, only a comparison gives a new time.
  const counts = [good, bad].map(({ shop }) => shop.operations.length);
  await passTime(5);
  for (const [index, { shop, isIn }] of [good, bad].entries()) {
    await waitUntil("the next import", async () => shop.operations.length > (counts[index] ?? 0));
    await waitUntil("its end", isIn("done"));
  }
  const imports = [good, bad].map(({ shop }) => shop.operations.length);

  bad.shop.refusesPrices = true;
  const { length } = bad.shop.pricePages;
  await passTime(40);
  await waitUntil("Shopify refuses the prices", async () => bad.shop.pricePages.length > length);
  await waitUntilGood(good.id);
  expect(await lineOf(bad.id)).toMatch(/^problem .*\b4\d min/);

  bad.shop.refusesPrices = false;
  await passTime(5);
  await waitUntilGood(bad.id);
  expect([good, bad].map(({ shop }) => shop.operations.length)).toEqual(imports);
});

it("gives no alert because the server was stopped", { timeout: TEST_MS }, async () => {
  const store = await installGoodShop();
  await startChecks();
  store.shop.throttled = Number.POSITIVE_INFINITY;
  await server.sendWebhook(store.domain, "products/update", { id: 1 });
  await server.crash();
  await passTime(180);
  await server.start();

  // The work of three hours waits, and the server needs some minutes for it.
  expect(await check(180), "the first check after the start").toBe("");
  expect(await check(), "the second one").toBe("");
  const { length } = store.shop.operations;
  store.shop.throttled = 0;
  await passTime(5); // Shopify also refused the comparison, and the next one is after 5 minutes.
  // The first look at the prices starts one more import.
  await waitUntil("the next import", async () => store.shop.operations.length > length);
  await waitUntil("its end", store.isIn("done"));
  await waitUntilGood(store.id);
  for (let count = 0; count < 4; count++) {
    expect(linesAbout(await check(), store.id)).toEqual([]);
  }

  // But a server that starts and then does not do its work is a problem.
  store.shop.throttled = Number.POSITIVE_INFINITY;
  await server.sendWebhook(store.domain, "products/update", { id: 1 });
  await server.crash();
  await passTime(180);
  await server.start();
  const messages = [await check(180)];
  for (let count = 0; count < 5; count++) messages.push(await check());
  expect(linesAbout(messages.join("\n"), store.id), await lineOf(store.id)).toHaveLength(1);
  store.shop.throttled = 0;
});

it("finds a store without a correct search index", { timeout: TEST_MS }, async () => {
  const [good, lost, old] = [
    await installGoodShop(),
    await installGoodShop(),
    await installGoodShop(),
  ];
  // While the server operates, it repairs an index in some seconds.
  await server.crash();
  await engine.request("DELETE", `/${await search.liveIndex(lost.id)}`);
  await search.requestRebuild(old.id);
  expect(await lineOf(lost.id)).toMatch(/^problem .*absent/);
  expect(await lineOf(old.id)).toMatch(/^problem .*old/);
  expect(await stateOf(good.id)).toBe("good");

  await server.start();
  for (const { id } of [lost, old]) await waitUntilReady(id);
});

it("does not blame the stores when the engine or the database does not answer", {
  timeout: TEST_MS,
}, async () => {
  const store = await installGoodShop();
  await engine.pause();
  try {
    const [{ code, output, errors }, alert] = await Promise.all([
      server.listStores(),
      server.listStores(["--alert"]),
    ]);
    expect(code, "neither good nor a problem of a store").toBe(2);
    expect(errors).toMatch(/search engine does not answer/i);
    expect(output, "the import is in the database").toMatch(
      new RegExp(`^good .*${store.id}.* done .*unknown`, "m"),
    );
    expect(alert.code, "the regular check must show that it did not operate").toBe(2);
    expect(alert.output).toBe("");
  } finally {
    await engine.resume();
  }

  const lost = await createPrimrowServer(
    "postgres://primrow:private-password@127.0.0.1:1/primrow",
    shopify.url,
    engine.url,
  );
  for (const options of [[], ["--alert"]]) {
    const { code, output, errors } = await lost.listStores(options);
    expect(code).toBe(2);
    expect(errors).toMatch(/database does not answer/i);
    expect(output + errors).not.toContain("private-password");
  }
});

it("sends only IDs, counts and error codes", () => {
  const text = sent.join("\n");
  expect(text).toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  expect(text).not.toMatch(/private-name|myshopify|secret|olive|example\.com/i);
});
