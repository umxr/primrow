// A stop without a plan also ends without an answer of Shopify, and each server looks for it each minute.
// These are the only tests that wait for the real minute, because packages/shopify/src/billing.test.ts has the
// rule. They wait at the same time. Each one has its own database, because a server without the settings ends
// all stops in it.
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { driver } from "../../packages/shopify/src/acceptance-driver.ts";
import { type FalsePartners, startFalsePartners } from "./partner-server.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const PAID = { id: "app-id", secret: "app-secret" };
const CUSTOM = { id: "custom-app", secret: "custom-secret" };
const WAIT = { timeout: 30_000, interval: 200 };
/** Each server looks one time each minute for the stops that must end. */
const MINUTE = { timeout: 75_000, interval: 500 };

let database: TestDatabase;
let shopify: FalseShopify;
let partners: FalsePartners;
let settings: Record<string, string>;
let billing: Record<string, string>;
let servers: PrimrowServer[] = [];

beforeAll(async () => {
  [database, shopify, partners] = await Promise.all([
    startPostgres(),
    startFalseShopify(),
    startFalsePartners(),
  ]);
  settings = {
    TRUSTED_PROXIES: "1",
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    FAKE_PARTNERS_URL: partners.url,
    SHOPIFY_APPS: [PAID, CUSTOM].map(({ id, secret }) => `${id}:${secret}`).join(","),
  };
  billing = {
    SHOPIFY_PAID_APP: PAID.id,
    SHOPIFY_PARTNER_ID: partners.id,
    SHOPIFY_PARTNER_TOKEN: partners.token,
    SHOPIFY_PLANS: "large:Large:500:9000",
  };
}, 120_000);
afterAll(async () => {
  await Promise.all(servers.map((server) => server.crash()));
  servers = [];
  await Promise.all([shopify?.close(), partners?.close(), database?.stop()]);
});

async function startServer(databaseUrl: string, more: Record<string, string>) {
  const server = await createPrimrowServer(databaseUrl, shopify.url, undefined, {
    ...settings,
    ...more,
  });
  servers.push(server);
  await server.start();
  return server;
}

/** A shop without a plan. */
async function stopShop(server: PrimrowServer, domain: string) {
  const { publicKey } = await installShop(server, shopify, domain, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [],
    collections: [],
  });
  /** Without a search engine, a search that is not stopped gives a different error. */
  const isStopped = async ({ url }: PrimrowServer) => {
    const query = new URLSearchParams({ key: publicKey, market: "1", locale: "en" });
    const answer = await fetch(`${url}/v1/search?${query}`);
    return (await answer.text()).includes("stopped");
  };
  await vi.waitFor(async () => expect(await isStopped(server)).toBe(true), WAIT);
  return isStopped;
}

describe.concurrent("each server looks each minute", () => {
  it("ends the stop when a different app replaces the paid one", async () => {
    await database.run("create database moved");
    const server = await startServer(database.url.replace(/[^/]+$/, "moved"), billing);
    const domain = "moved.myshopify.com";
    const isStopped = await stopShop(server, domain);
    expect((await server.uninstall(domain)).status).toBe(200);
    expect((await server.of(CUSTOM).openApp(domain)).status).toBe(200);
    await vi.waitFor(async () => expect(await isStopped(server)).toBe(false), MINUTE);
  }, 150_000);

  it("ends a stop that an old server makes again after the start of a new one without the settings", async () => {
    const old = await startServer(database.url, billing);
    const domain = "two-servers.myshopify.com";
    const isStopped = await stopShop(old, domain);
    const readTime = async () =>
      (await driver.readBillingTime(database.url, domain))?.getTime() ?? 0;

    const before = await readTime();
    const next = await startServer(database.url, {});
    // The new server ends the stop, and then the old one asks Shopify again and saves "no plan".
    await vi.waitFor(async () => expect(await readTime()).toBeGreaterThan(before), WAIT);
    await old.crash();
    await sleep(6000); // Longer than a server keeps the state of a store.
    expect(await isStopped(next)).toBe(true);
    await vi.waitFor(async () => expect(await isStopped(next)).toBe(false), MINUTE);
  }, 150_000);
});
