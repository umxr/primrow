// A stop without a plan also ends without an answer of Shopify, and each server looks for it each minute.
// This file has its own database, because a server without the settings ends all stops in it.
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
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
let servers: PrimrowServer[] = [];

beforeAll(async () => {
  [database, shopify, partners] = await Promise.all([
    startPostgres(),
    startFalseShopify(),
    startFalsePartners(),
  ]);
  const key = randomBytes(32).toString("base64");
  const settings = {
    TRUSTED_PROXIES: "1",
    ENCRYPTION_KEY: key,
    FAKE_PARTNERS_URL: partners.url,
    SHOPIFY_APPS: [PAID, CUSTOM].map(({ id, secret }) => `${id}:${secret}`).join(","),
  };
  const billing = {
    SHOPIFY_PAID_APP: PAID.id,
    SHOPIFY_PARTNER_ID: partners.id,
    SHOPIFY_PARTNER_TOKEN: partners.token,
    SHOPIFY_PLANS: "large:Large:500:9000",
  };
  for (const more of [billing, {}]) {
    servers.push(
      await createPrimrowServer(database.url, shopify.url, undefined, { ...settings, ...more }),
    );
  }
}, 120_000);
afterAll(async () => {
  await Promise.all(servers.map((server) => server.crash()));
  servers = [];
  await Promise.all([shopify?.close(), partners?.close(), database?.stop()]);
});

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
  return { domain, isStopped };
}

it("ends the stop in about one minute when a different app replaces the paid one", async () => {
  const [server] = servers as [PrimrowServer];
  await server.start();
  const moved = await stopShop(server, "moved.myshopify.com");
  const both = await stopShop(server, "both.myshopify.com");
  expect((await server.uninstall(moved.domain)).status).toBe(200);
  for (const { domain } of [moved, both])
    expect((await server.of(CUSTOM).openApp(domain)).status).toBe(200);
  await vi.waitFor(async () => expect(await moved.isStopped(server)).toBe(false), MINUTE);
  // The paid app is still there, and its last answer was "no plan".
  await sleep(6000); // Longer than a server keeps the state of a store.
  expect(await both.isStopped(server)).toBe(true);
  expect((await server.uninstall(both.domain)).status).toBe(200);
  await vi.waitFor(async () => expect(await both.isStopped(server)).toBe(false), WAIT);
  await server.crash();
}, 150_000);

it("ends a stop that an old server makes again after the start of a new one without the settings", async () => {
  const [old, next] = servers as [PrimrowServer, PrimrowServer];
  await old.start();
  const { domain, isStopped } = await stopShop(old, "two-servers.myshopify.com");

  const startedAt = Date.now();
  await next.start();
  // The new server ends the stop, and then the old one asks Shopify again and saves "no plan".
  await vi.waitFor(async () => {
    const savedAt = await driver.readBillingTime(database.url, domain);
    expect(savedAt?.getTime()).toBeGreaterThan(startedAt);
  }, WAIT);
  await old.crash();
  await sleep(6000); // Longer than a server keeps the state of a store.
  expect(await isStopped(next)).toBe(true);
  await vi.waitFor(async () => expect(await isStopped(next)).toBe(false), MINUTE);
}, 150_000);
