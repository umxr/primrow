// UMA-415: when one shop has a fault and its merchant does not answer, the operator stops Primrow for this
// shop only. Its theme then shows the products of Shopify, and all other shops keep their search.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { connectDatabase } from "../../apps/server/src/database.ts";
import { driver as shopifyDriver } from "../../packages/shopify/src/acceptance-driver.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, listMembers } from "./shopify-store.ts";

/** The operator and the shoppers must see a change after this time. */
const SOON = { timeout: 10_000, interval: 200 };
const WAIT = { timeout: 40_000, interval: 200 };
const COLLECTION = gid("Collection", 1);
const PRODUCTS = `collections/${encodeURIComponent(COLLECTION)}/products`;
const ORDER = `collection-orders/${encodeURIComponent(COLLECTION)}`;

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

async function newShop(name: string) {
  const shop = await installShop(server, shopify, `${name}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: `Shirt ${id}` })),
    collections: [{ id: 1, title: "Summer", productIds: [1, 2, 3] }],
  });
  await vi.waitFor(async () => expect((await shop.get(PRODUCTS)).total).toBe(3), WAIT);
  return { ...shop, id: await shopifyDriver.findStoreId(database.url, shop.domain) };
}
const searches = ["search", "autocomplete", PRODUCTS];
const statuses = ({ search, publicKey, secretKey }: Shop) =>
  Promise.all(
    [publicKey, secretKey].flatMap((key) =>
      searches.map(async (path) => (await search(path, { q: "shirt" }, key)).status),
    ),
  );
/** With a secret key, or as a person in the app. */
const previews = async (shop: Shop, { asPerson = false } = {}) => {
  const query = "country=GB&locale=en";
  const unsaved = { rules: [], synonyms: [] };
  const answers = [];
  for (const [method, path, body] of [
    ["GET", `preview/search?q=shirt&${query}`],
    ["POST", `preview/search?q=shirt&${query}`, unsaved],
    ["GET", `preview/${PRODUCTS}?${query}`],
  ] as const) {
    const init = { method, ...(body && { body: JSON.stringify(body) }) };
    const answer = await (asPerson
      ? server.asMerchant(shop.domain, `/v1/${path}`, init)
      : shop.send(method, path, body));
    const { total, error } = (await answer.json()) as { total?: number; error?: string };
    answers.push([answer.status, total ?? error, answer.headers.get("retry-after")]);
  }
  return answers;
};
const all = (status: number) => Array.from({ length: 2 * searches.length }, () => status);
/** What the collection page of the theme shows without Primrow. */
const firstInTheme = ({ source }: Shop) => {
  const [summer] = source.store.collections;
  return summer && listMembers(source.store, summer)[0]?.id;
};
async function pin({ send }: Shop, id: number) {
  const rules = [{ name: "Summer", collections: [COLLECTION], pin: [gid("Product", id)] }];
  const saved = await send("PUT", "rules/draft", { rules });
  expect(saved.status).toBe(200);
  const { version } = (await saved.json()) as { version: number };
  expect((await send("POST", "rules/publish", { version })).status).toBe(200);
}

it("stops one store and starts it again, and all others continue", {
  timeout: 150_000,
}, async () => {
  const [bad, good] = await Promise.all([newShop("bad"), newShop("good")]);
  for (const shop of [bad, good]) {
    shop.source.canWrite = true;
    await pin(shop, 2);
    expect((await shop.send("PUT", ORDER)).status).toBe(204);
  }
  await vi.waitFor(() => expect([bad, good].map(firstInTheme)).toEqual([2, 2]), WAIT);
  expect((await server.listStores()).code).toBe(0);

  let isEnd = false;
  let seen = 0;
  const shopper = (async () => {
    for (; !isEnd; seen++) {
      expect((await good.search("search", { q: "shirt" })).status).toBe(200);
      await sleep(100);
    }
  })();
  shopper.catch(() => {}); // The test reads its error at the end.

  const stopped = await server.switchStore("stop", bad.id);
  expect(stopped).toMatchObject({ code: 0, output: expect.stringContaining(bad.id) });
  await vi.waitFor(async () => expect(await statuses(bad)).toEqual(all(503)), SOON);
  expect(await statuses(good)).toEqual(all(200));
  const answer = await bad.search("search", { q: "shirt" });
  expect(await answer.json()).toEqual({ error: expect.stringContaining("stopped") });
  expect(Number(answer.headers.get("retry-after"))).toBeGreaterThan(0);

  // A stop is the same for each key. A person in the app prepares the search before the start.
  const refused = await bad.search("search", { q: "shirt" }, bad.secretKey);
  const { error } = (await refused.json()) as { error: string };
  const seen503 = [503, error, refused.headers.get("retry-after")];
  expect(await previews(bad)).toEqual([seen503, seen503, seen503]);
  const products = [200, 3, null];
  expect(await previews(bad, { asPerson: true })).toEqual([products, products, products]);
  expect(await previews(good)).toEqual([products, products, products]);

  // An order after an earlier click is correct, so its event counts.
  const event = { id: randomUUID(), type: "cart", product: gid("Product", 1), quantity: 1 };
  const visit = { consent: true, session: randomUUID(), country: "GB", events: [event] };
  const saved = await bad.send("POST", "events", visit, bad.publicKey);
  expect(saved.status, await saved.text()).toBe(204);
  expect(await bad.get("store", {}, bad.secretKey)).toMatchObject({ isStopped: true });
  expect(await good.get("store", {}, good.secretKey)).toMatchObject({ isStopped: false });
  // The merchant can correct the rules. They come to the shoppers only after the start.
  await Promise.all([pin(bad, 3), pin(good, 3)]);

  // Nobody forgets a stopped store.
  const { code, output } = await server.listStores();
  expect(code).toBe(1);
  expect(output).toMatch(new RegExp(`${bad.id}: .*stopped`, "i"));
  expect(output).toContain(`start-store ${bad.id}`);
  expect(output).not.toMatch(new RegExp(`${good.id}: `));

  // The stop stays after a restart, and Shopify still has the order from before the stop.
  isEnd = true;
  await shopper;
  expect(seen).toBeGreaterThan(10);
  await server.crash();
  await server.start();
  await vi.waitFor(async () => expect(await statuses(good)).toEqual(all(200)), WAIT);
  expect(await statuses(bad)).toEqual(all(503));
  // The turn of the stopped store is first, so the server had its chance when the other store is done.
  await database.run(
    `update shopify_collection_order set due_at = now() - case when shop = '${bad.domain}'
       then interval '1 minute' else interval '0' end`,
  );
  await vi.waitFor(() => expect(firstInTheme(good)).toBe(3), WAIT);
  await sleep(1000);
  expect(firstInTheme(bad)).toBe(2);

  expect((await server.switchStore("start", bad.id)).code).toBe(0);
  await vi.waitFor(async () => expect(await statuses(bad)).toEqual(all(200)), SOON);
  expect(await previews(bad)).toEqual([products, products, products]);
  await vi.waitFor(() => expect(firstInTheme(bad)).toBe(3), WAIT);
  expect((await server.listStores()).code).toBe(0);

  // The merchant can end the order of Primrow also after a stop.
  expect((await server.switchStore("stop", bad.id)).code).toBe(0);
  expect((await bad.send("DELETE", ORDER)).status).toBe(204);
  await vi.waitFor(() => expect(firstInTheme(bad)).toBe(1), WAIT);
});

it("does not stop a store later when the command told of a failure", async () => {
  const shop = await newShop("locked");
  const pool = connectDatabase(database.url);
  const other = await pool.connect();
  try {
    await other.query("begin");
    await other.query("select from store where id = $1 for update", [shop.id]);
    const { code, errors } = await server.switchStore("stop", shop.id);
    expect([code, errors]).toEqual([2, expect.stringContaining("database")]);
    await other.query("commit");
    await sleep(500);
    const { rows } = await pool.query("select stopped_at from store where id = $1", [shop.id]);
    expect(rows).toEqual([{ stopped_at: null }]);
  } finally {
    other.release();
    await pool.end();
  }
}, 60_000);

it("tells the operator about a wrong ID or a wrong command, and changes nothing", async () => {
  const shop = await newShop("same");
  for (const id of [randomUUID(), shop.domain, "' or true --"]) {
    const { code, errors } = await server.switchStore("stop", id);
    expect([code, errors]).toEqual([1, expect.stringContaining("no store")]);
  }
  for (const options of [[], ["stop"], ["halt", shop.id], ["stop", shop.id, shop.id]]) {
    expect((await server.switchStore(...options)).code, options.join(" ")).toBe(2);
  }
  // The cache of the server keeps a store for 5 seconds.
  await sleep(6000);
  expect(await statuses(shop)).toEqual(all(200));
  // A second stop and a second start are not a fault.
  for (const command of ["stop", "stop", "start", "start"]) {
    expect((await server.switchStore(command, shop.id)).code).toBe(0);
  }
  await vi.waitFor(async () => expect(await statuses(shop)).toEqual(all(200)), SOON);
});
