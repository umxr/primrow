// UMA-390: the data of a store goes 7 days after the uninstall, also without the webhook shop/redact.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import type { TimeDriver } from "./shopify-collections.test.ts";
import type { ShopifyDriver } from "./shopify-import.test.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const DAY = 24 * 60;
const MINUTE = 1;

let database: TestDatabase;
let shopify: FalseShopify;
/** It gets the webhooks. The deletion occurs at the start of a server, and then each hour. */
let server: PrimrowServer;
let driver: ShopifyDriver & TimeDriver;
const ENCRYPTION_KEY = randomBytes(32).toString("base64");

beforeAll(async () => {
  [database, shopify] = await Promise.all([startPostgres(), startFalseShopify()]);
  server = await newServer();
  await server.start();
  const file = new URL("../../packages/shopify/src/acceptance-driver.ts", import.meta.url);
  if (!existsSync(file)) throw new Error("The part does not exist: no packages/shopify");
  driver = (await import(file.href)).driver;
}, 120_000);

afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

const newServer = (settings: Record<string, string> = {}) =>
  createPrimrowServer(database.url, shopify.url, undefined, { ENCRYPTION_KEY, ...settings });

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
  return {
    domain,
    storeId: await driver.findStoreId(database.url, domain),
    isStored: async () => (await database.dump()).includes(domain),
    pass: (minutes: number) => driver.passTime(database.url, domain, minutes),
  };
}

/** Starts servers together, waits until one tells about this store, and gives the logs. */
async function startUntilDeleted(storeId: string, servers: PrimrowServer[]) {
  await Promise.all(servers.map((each) => each.start()));
  const readLog = () => servers.map(({ log }) => log).join("");
  try {
    await vi.waitFor(() => expect(readLog()).toContain(storeId), { timeout: 10_000 });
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
  expect(log).not.toContain(waiting.storeId);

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
  expect(log.split(storeId)).toHaveLength(2);
});
