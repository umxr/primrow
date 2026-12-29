// UMA-312: a theme gets the address of the server and a public key, without work for the merchant.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { driver as shopifyDriver } from "../../packages/shopify/src/acceptance-driver.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const DOMAIN = "theme.myshopify.com";
const [FIRST_URL, SECOND_URL] = ["https://search.example.com", "https://new.example.com"];
const WAIT = { timeout: 30_000 };

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
const servers: PrimrowServer[] = [];
let shop: Shop;

const ENCRYPTION_KEY = randomBytes(32).toString("base64");
async function startServer(PUBLIC_URL: string) {
  const all = { TRUSTED_PROXIES: "1", ENCRYPTION_KEY, PUBLIC_URL };
  const server = await createPrimrowServer(database.url, shopify.url, engine.url, all);
  servers.push(server);
  await server.start();
  return server;
}
/** What the theme can read. */
const connection = () => JSON.parse(shop.source.appMetafields["primrow.connection"] ?? "{}");
/** Asks again and again, because the end of an import moves the next comparison to a later time. */
const compareUntil = (isTrue: () => void | Promise<void>) =>
  vi.waitFor(
    async () => {
      await shopifyDriver.requestComparison(database.url, DOMAIN, "recent");
      await isTrue();
    },
    { ...WAIT, interval: 500 },
  );
const themeKeys = async () => {
  const { keys } = (await (await shop.send("GET", "keys")).json()) as {
    keys: { id: string; type: string; name: string; key?: string }[];
  };
  return keys.filter(({ name }) => name === "Theme");
};

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
}, 120_000);
afterAll(async () => {
  await Promise.all(servers.map((server) => server.crash()));
  await Promise.all([shopify?.close(), database?.stop()]);
});

it("connects the theme after the first import, and keeps the connection correct", {
  timeout: 90_000,
}, async () => {
  const first = await startServer(FIRST_URL);
  shop = await installShop(first, shopify, DOMAIN, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: "Linen shirt", variants: [{ value: "Red", price: 10 }] }],
    collections: [],
  });
  // The server compares a store only after its first import, so that the theme never shows a store
  // without products.
  await compareUntil(() => expect(connection().url).toBe(FIRST_URL));
  const [key, ...others] = await themeKeys();
  expect(others).toEqual([]);
  expect(key).toMatchObject({ type: "public", key: expect.stringMatching(/^pk_/) });
  expect(connection()).toEqual({ url: FIRST_URL, key: key?.key });
  const search = async () => (await shop.search("search", {}, connection().key)).status;
  await vi.waitFor(async () => expect(await search()).toBe(200), WAIT);

  // The merchant deletes the key.
  const deleted = await first.asMerchant(DOMAIN, `/v1/keys/${key?.id}`, { method: "DELETE" });
  expect(deleted.status).toBe(204);
  await compareUntil(() => expect(connection().key).not.toBe(key?.key));
  const [second] = await themeKeys();
  expect(connection()).toEqual({ url: FIRST_URL, key: second?.key });

  // Without a difference, the server writes nothing.
  const { metafieldReads, metafieldWrites } = shop.source;
  await compareUntil(() => expect(shop.source.metafieldReads).toBeGreaterThan(metafieldReads + 1));
  expect(shop.source.metafieldWrites).toBe(metafieldWrites);

  // A server with a new address uses the same key.
  await first.stop();
  // A refusal of Shopify does not stop the comparison of the products.
  shop.source.refusesMetafields = true;
  const server = await startServer(SECOND_URL);
  const [shirt] = shop.source.store.products;
  const product = { ...shirt, id: 1, title: "Cotton shirt", updatedAt: new Date() };
  shop.source.store = { ...shop.source.store, products: [product] };
  const titles = async () => {
    const answer = await fetch(`${server.url}/v1/search?country=GB&locale=en&key=${second?.key}`);
    const { products = [] } = (await answer.json()) as { products?: { title: string }[] };
    return products.map(({ title }) => title);
  };
  await compareUntil(async () => expect(await titles()).toEqual(["Cotton shirt"]));
  expect(connection().url).toBe(FIRST_URL);
  expect(server.log).toContain("has no new connection");
  shop.source.refusesMetafields = false;
  await compareUntil(() => expect(connection()).toEqual({ url: SECOND_URL, key: second?.key }));
  expect(shopify.mistakes).toEqual([]);
});
