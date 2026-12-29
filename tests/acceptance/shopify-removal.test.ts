// UMA-390: the data of a store goes 7 days after the uninstall, with and without the webhook
// shop/redact.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer, uninstallOf } from "./primrow-server.ts";
import type { TimeDriver } from "./shopify-collections.test.ts";
import type { ShopifyDriver } from "./shopify-import.test.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const DAY = 24 * 60;
const MINUTE = 1;
const TIME = /\d{4}-\d\d-\d\dT[\d:.]+Z/;

let database: TestDatabase;
let engineUrl: string;
let shopify: FalseShopify;
/** It gets the webhooks. The deletion occurs at the start of a server, and then each hour. */
let server: PrimrowServer;
let driver: ShopifyDriver & TimeDriver;
const ENCRYPTION_KEY = randomBytes(32).toString("base64");

beforeAll(async () => {
  [database, shopify, { url: engineUrl }] = await Promise.all([
    startPostgres(),
    startFalseShopify(),
    shareOpenSearch(),
  ]);
  server = await newServer();
  await server.start();
  const file = new URL("../../packages/shopify/src/acceptance-driver.ts", import.meta.url);
  if (!existsSync(file)) throw new Error("The part does not exist: no packages/shopify");
  driver = (await import(file.href)).driver;
}, 300_000);

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

const newServer = (settings: Record<string, string> = {}) =>
  createPrimrowServer(database.url, shopify.url, engineUrl, { ENCRYPTION_KEY, ...settings });

let shops = 0;
async function installShop() {
  const domain = `leaves-${++shops}.myshopify.com`;
  shopify.addShop(domain, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: `Lamp of ${domain}` }],
    collections: [],
  });
  expect((await server.openApp(domain)).status).toBe(200);
  await vi.waitFor(
    async () => {
      const { state } = (await (await server.readImport(domain)).json()) as { state: string };
      expect(state).toBe("done");
    },
    { timeout: 30_000, interval: 50 },
  );
  const storeId = await driver.findStoreId(database.url, domain);
  const hasIndex = async () =>
    (await (await fetch(`${engineUrl}/_cat/indices?h=index`)).text()).includes(storeId);
  await vi.waitUntil(hasIndex, { timeout: 30_000, interval: 100 });
  return {
    domain,
    storeId,
    hasIndex,
    isStored: async () => (await database.dump()).includes(domain),
    pass: (minutes: number) => driver.passTime(database.url, domain, minutes),
  };
}

const linesAbout = (storeId: string, log: string) =>
  log.split("\n").filter((line) => line.includes(storeId));
/** The lines that tell when the server deletes this store. The indexer also writes lines about it. */
const timesAbout = (storeId: string, log: string) =>
  linesAbout(storeId, log).filter((line) => TIME.test(line));
const deletionOf = (storeId: string) => `Store ${storeId} is deleted, 7 days after the uninstall`;

/** Starts servers together, waits until one tells the deletion of this store, and gives the logs. */
async function startUntilDeleted(storeId: string, servers: PrimrowServer[]) {
  await Promise.all(servers.map((each) => each.start()));
  const readLog = () => servers.map(({ log }) => log).join("");
  try {
    await vi.waitFor(() => expect(readLog()).toContain(deletionOf(storeId)), { timeout: 10_000 });
    // A second server must also have the time to try it.
    await sleep(1000);
  } finally {
    await Promise.all(servers.map((each) => each.crash()));
  }
  return readLog();
}

it("deletes the data 7 days after the uninstall, and not before", async () => {
  const [gone, waiting, installed] = [
    await installShop(),
    await installShop(),
    await installShop(),
  ];
  for (const { domain } of [gone, waiting]) {
    expect((await server.uninstall(domain)).status).toBe(200);
  }
  await gone.pass(7 * DAY);
  await waiting.pass(7 * DAY - MINUTE);
  await installed.pass(30 * DAY);

  const log = await startUntilDeleted(gone.storeId, [await newServer()]);
  expect(await gone.isStored()).toBe(false);
  expect(await waiting.isStored(), "one minute too early").toBe(true);
  expect(await installed.isStored(), "the app is installed").toBe(true);
  expect(log).not.toContain("myshopify.com");
  const [line, ...others] = linesAbout(waiting.storeId, log);
  expect(line, "the operator sees each store that waits").toMatch(TIME);
  expect(others).toEqual([]);
  // The process that deletes the index can be a different one.
  await vi.waitUntil(async () => !(await gone.hasIndex()), { timeout: 10_000, interval: 100 });
  expect(await waiting.hasIndex()).toBe(true);

  // Shopify can send the webhook after that.
  const payload = { shop_domain: gone.domain };
  expect((await server.sendWebhook(gone.domain, "shop/redact", payload)).status).toBe(200);
});

it("keeps the store of a merchant who comes back immediately before the deletion", async () => {
  const [gone, returned] = [await installShop(), await installShop()];
  for (const { domain, pass } of [gone, returned]) {
    expect((await server.uninstall(domain)).status).toBe(200);
    await pass(7 * DAY);
  }
  expect((await server.openApp(returned.domain)).status).toBe(200);

  await startUntilDeleted(gone.storeId, [await newServer()]);
  expect(await gone.isStored()).toBe(false);
  expect(await returned.isStored()).toBe(true);
  expect(await driver.findStoreId(database.url, returned.domain)).toBe(returned.storeId);
  expect((await server.asMerchant(returned.domain, "/shopify/theme")).status).toBe(200);
});

it("deletes the data also when the operator removed the app from the settings", async () => {
  const { domain, storeId, pass, isStored } = await installShop();
  expect((await server.uninstall(domain)).status).toBe(200);
  await pass(7 * DAY);
  // The last app is gone, so the server operates without Shopify.
  const withoutApps = await newServer({ SHOPIFY_APPS: "", ENCRYPTION_KEY: "" });
  await startUntilDeleted(storeId, [withoutApps]);
  expect(await isStored()).toBe(false);
});

it("deletes the data one time when two servers start together", async () => {
  const { domain, storeId, pass, isStored } = await installShop();
  expect((await server.uninstall(domain)).status).toBe(200);
  await pass(7 * DAY);
  const log = await startUntilDeleted(storeId, [await newServer(), await newServer()]);
  expect(await isStored()).toBe(false);
  // The indexer also writes lines about this store. A failed deletion has this end too.
  const lines = linesAbout(storeId, log).filter((line) => line.includes("after the uninstall"));
  expect(lines).toEqual([deletionOf(storeId)]);
});

it("deletes the data without a new start of the server", async () => {
  const { domain, storeId, pass, isStored } = await installShop();
  expect((await server.uninstall(domain)).status).toBe(200);
  // The server gets no setting for this. In its process, each time of 10 minutes or more is short.
  const script = `const wait = globalThis.setTimeout;
    globalThis.setTimeout = (run, ms, ...rest) => wait(run, ms >= 600_000 ? 200 : ms, ...rest);`;
  const module = `data:text/javascript,${encodeURIComponent(script)}`;
  const quick = await newServer({ NODE_OPTIONS: `--import=${module}` });
  await quick.start();
  try {
    await vi.waitUntil(() => timesAbout(storeId, quick.log).length > 0, { timeout: 10_000 });
    expect(await isStored()).toBe(true);
    await pass(7 * DAY);
    await vi.waitUntil(() => quick.log.includes(deletionOf(storeId)), { timeout: 10_000 });
    expect(await isStored()).toBe(false);
  } finally {
    await quick.crash();
  }
});

it("does not delete the data at shop/redact, and does not start the 7 days again", async () => {
  const { domain, storeId, pass, isStored } = await installShop();
  const { length } = server.log;
  expect((await server.uninstall(domain)).status).toBe(200);
  const readLines = () => timesAbout(storeId, server.log.slice(length));
  // The operator can then stop a wrong deletion.
  await vi.waitUntil(() => readLines().length > 0, { timeout: 2000 });
  const [time = ""] = readLines()[0]?.match(TIME) ?? [];
  const minutes = (Date.parse(time) - Date.now()) / 60_000;
  expect(Math.abs(minutes - 7 * DAY)).toBeLessThan(MINUTE);

  await pass(6 * DAY);
  const payload = { shop_domain: domain };
  expect((await server.sendWebhook(domain, "shop/redact", payload)).status).toBe(200);
  expect(await isStored()).toBe(true);
  expect(readLines()).toHaveLength(1);

  await pass(1 * DAY);
  await startUntilDeleted(storeId, [await newServer()]);
  expect(await isStored()).toBe(false);
});

/** The status of a request of the admin page. Without access to Shopify, it is 404. */
const statusOf = async (domain: string) => (await server.readImport(domain)).status;

it("takes the shop of an uninstall only from the part of the message that Shopify signs", async () => {
  const [leaver, user] = [await installShop(), await installShop()];
  // Each of these is a correct message of Shopify, but its headers tell something different.
  const product = { id: 1, title: "Lamp", handle: "lamp" };
  for (const topic of ["app/uninstalled", "shop/redact"]) {
    expect((await server.sendWebhook(user.domain, topic, product)).status, topic).toBe(401);
  }
  await server.endTokens(leaver.domain);
  const message = uninstallOf(leaver.domain);
  const response = await server.sendWebhook(user.domain, "app/uninstalled", message);
  expect(response.status).toBe(200);
  expect(await statusOf(leaver.domain)).toBe(404);

  await user.pass(30 * DAY);
  await leaver.pass(7 * DAY);
  await startUntilDeleted(leaver.storeId, [await newServer()]);
  expect(await user.isStored()).toBe(true);
  expect(await statusOf(user.domain)).toBe(200);
});

it("ends the access only when Shopify does not accept the tokens now", async () => {
  const { domain, storeId } = await installShop();
  expect((await server.uninstall(domain)).status).toBe(200);
  expect((await server.openApp(domain)).status).toBe(200);
  // The old message comes again, and tells a new time. Shopify does not sign the time.
  const send = (time?: Date) =>
    server.sendWebhook(domain, "app/uninstalled", uninstallOf(domain), time);
  // Shopify then sends it again later, because the tokens possibly end some seconds after the message.
  for (const time of [new Date(), new Date(Date.now() + DAY * 60_000)]) {
    expect((await send(time)).status).toBe(502);
  }
  expect(await statusOf(domain)).toBe(200);

  await server.endTokens(domain);
  const { length } = server.log;
  expect((await send()).status).toBe(200);
  expect(await statusOf(domain)).toBe(404);
  await vi.waitFor(() => expect(timesAbout(storeId, server.log.slice(length))).toHaveLength(1));
});

it("does not lose an uninstall when the clock of the server is one minute ahead", async () => {
  const { domain, storeId } = await installShop();
  await server.endTokens(domain);
  const { length } = server.log;
  const time = new Date(Date.now() - MINUTE * 60_000);
  const message = uninstallOf(domain);
  expect((await server.sendWebhook(domain, "app/uninstalled", message, time)).status).toBe(200);
  expect(await statusOf(domain)).toBe(404);
  await vi.waitFor(() => expect(timesAbout(storeId, server.log.slice(length))).toHaveLength(1));
});
