// UMA-389: a merchant moves from their own app to a different one, such as the app of the App Store.
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { connectDatabase } from "../../apps/server/src/database.ts";
import { driver as shopifyDriver } from "../../packages/shopify/src/acceptance-driver.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const WAIT = { timeout: 30_000, interval: 200 };
const OLD = { id: "app-id", secret: "app-secret" };
const NEW = { id: "new-app-id", secret: "new-app-secret" };
const EDITOR = "2";
const COLLECTION = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let engineUrl: string;
let shops = 0;

const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const makeServer = (databaseUrl: string, apps: (typeof OLD)[]) =>
  createPrimrowServer(databaseUrl, shopify.url, engineUrl, (url) => ({
    TRUSTED_PROXIES: "1",
    PUBLIC_URL: url,
    ENCRYPTION_KEY,
    SHOPIFY_APPS: apps.map(({ id, secret }) => `${id}:${secret}`).join(","),
  }));

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  engineUrl = engine.url;
  shopify = await startFalseShopify();
  server = await makeServer(database.url, [OLD, NEW]);
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

/** A store with the old app: a theme that is connected, and a pixel. */
async function newShop(by = server, databaseUrl = database.url) {
  const shop = await installShop(by, shopify, `move-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: `Shirt ${id}` })),
    collections: [{ id: 1, title: "Summer", productIds: [1, 2, 3] }],
  });
  shop.source.canReadEvents = true;
  await compareUntil(shop, () => expect(shop.source.pixel).toBeDefined(), databaseUrl);
  await vi.waitFor(async () => expect((await shop.get(COLLECTION)).total).toBe(3), WAIT);
  return shop;
}
const compareUntil = ({ domain }: Shop, isTrue: () => void, databaseUrl = database.url) =>
  vi.waitFor(async () => {
    await shopifyDriver.requestComparison(databaseUrl, domain, "recent");
    isTrue();
  }, WAIT);
const newAppIn = ({ source }: Shop) => {
  const app = source.otherApps[NEW.id];
  if (!app) throw new Error("The new app has no token");
  return app;
};
const connectionOf = (app: { appMetafields: Record<string, string> }) =>
  app.appMetafields["primrow.connection"];
const settingsOf = (app: { pixel?: { settings: string } | undefined }) =>
  app.pixel && JSON.parse(app.pixel.settings);

it("keeps all data and answers each search during the full move", {
  timeout: 120_000,
}, async () => {
  const shop = await newShop();
  const { domain } = shop;
  shop.source.staff[EDITOR] = {
    ...{ first_name: "Eddie", last_name: "Editor", email: "eddie@example.com" },
    ...{ email_verified: true, account_owner: false },
  };
  expect((await server.openApp(domain, EDITOR)).status).toBe(200);
  const rules = [{ name: "Summer", collections: [gid("Collection", 1)], pin: [gid("Product", 3)] }];
  const saved = await shop.send("PUT", "rules/draft", { rules });
  expect(saved.status, await saved.clone().text()).toBe(200);
  const { version } = (await saved.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  const idsOf = async () => (await shop.get(COLLECTION)).products.map(({ id }) => id);
  await vi.waitFor(async () => expect((await idsOf())[0]).toBe(gid("Product", 3)), WAIT);
  const expected = await idsOf();
  const read = async (path: string, by = server.of(OLD)) =>
    (await by.asMerchant(domain, `/v1/${path}`)).json();
  const paths = ["store", "people", "keys", "rules/draft", "rules/versions"];
  const before = await Promise.all(paths.map((path) => read(path)));

  let isMoving = true;
  let searches = 0;
  const shopper = (async () => {
    while (isMoving) {
      expect(await idsOf()).toEqual(expected);
      searches++;
      await sleep(50);
    }
  })();

  // The merchant installs the new app. The old one is still there.
  const next = server.of(NEW);
  expect((await next.openApp(domain)).status).toBe(200);
  // The blocks of both apps use the same address and key, so the theme can change at any time.
  await compareUntil(shop, () => {
    expect(connectionOf(newAppIn(shop))).toBeDefined();
    expect(connectionOf(newAppIn(shop))).toBe(connectionOf(shop.source));
  });
  expect(await Promise.all(paths.map((path) => read(path, next)))).toEqual(before);
  expect((await next.openApp(domain, EDITOR)).status).toBe(200);
  expect(await read("people", next)).toEqual(await read("people"));

  // The merchant removes the old app. Shopify sends the second message 48 hours later.
  expect((await server.uninstall(domain)).status).toBe(200);
  const redact = { shop_domain: domain };
  expect((await server.sendWebhook(domain, "shop/redact", redact)).status).toBe(200);
  await vi.waitFor(async () => {
    const { status } = await server.asMerchant(domain, "/v1/store");
    expect(status, "the old app").toBe(401);
  }, WAIT);
  // The server deletes a store 7 days after the merchant removed its last app.
  await shopifyDriver.passTime(database.url, domain, 15 * 24 * 60);
  await sleep(3000);
  expect(await Promise.all(paths.map((path) => read(path, next)))).toEqual(before);
  expect((await shop.send("GET", "rules/draft")).status, "the secret key").toBe(200);

  isMoving = false;
  await shopper;
  expect(searches).toBeGreaterThan(20);
  // A change on Shopify still comes into the search.
  const { store } = shop.source;
  shop.source.store = {
    ...store,
    products: store.products.map((product) =>
      product.id === 2 ? { ...product, title: "Blanket", updatedAt: new Date() } : product,
    ),
  };
  const change = { id: 2, admin_graphql_api_id: gid("Product", 2) };
  expect((await next.sendWebhook(domain, "products/update", change)).status).toBe(200);
  await vi.waitFor(
    async () => expect((await shop.get("search", { q: "blanket" })).total).toBe(1),
    WAIT,
  );
});

it("counts an order one time, because only one app keeps a pixel", {
  timeout: 90_000,
}, async () => {
  const shop = await newShop();
  const next = server.of(NEW);
  const state = async (method = "GET") => {
    const answer = await next.asMerchant(shop.domain, "/v1/order-tracking", { method });
    return [answer.status, ((await answer.json()) as { state?: string }).state];
  };
  expect((await next.openApp(shop.domain)).status).toBe(200);
  // The old app counts until the merchant gives the permission to the new one.
  await compareUntil(shop, () => expect(connectionOf(newAppIn(shop))).toBeDefined());
  expect(await state()).toEqual([200, "off"]);
  expect(shop.source.pixel).toBeDefined();
  // Only the new app can start the count now. The page of the old one tells this, and changes nothing.
  const refused = await server.asMerchant(shop.domain, "/v1/order-tracking", { method: "PUT" });
  expect([refused.status, await refused.text()]).toEqual([409, expect.stringContaining("last")]);
  expect(shop.source).toMatchObject({ canReadEvents: true, pixel: {} });

  const { pixelWrites } = shop.source;
  newAppIn(shop).canReadEvents = true;
  expect(await state("PUT")).toEqual([200, "on"]);
  expect(settingsOf(newAppIn(shop))).toEqual(JSON.parse(connectionOf(shop.source) ?? ""));
  expect([shop.source.pixel, shop.source.canReadEvents]).toEqual([undefined, false]);

  // Shopify does not delete the pixel of the old app now. The new app counts, and the server tries again.
  shop.source.canReadEvents = true;
  shop.source.pixel = { id: gid("WebPixel", 9), settings: newAppIn(shop).pixel?.settings ?? "" };
  shop.source.refusesPixel = true;
  expect(await state("PUT")).toEqual([200, "on"]);
  expect(shop.source.pixel).toBeDefined();
  shop.source.refusesPixel = false;
  // The comparison gives the permission back after the pixel is gone, and only then it is complete.
  const old = () => [shop.source.pixel, shop.source.canReadEvents];
  await compareUntil(shop, () => expect(old()).toEqual([undefined, false]));
  expect(await state()).toEqual([200, "on"]);

  // The merchant ends the count, so no pixel stays in the old app.
  shop.source.canReadEvents = true;
  shop.source.pixel = { id: gid("WebPixel", 9), settings: newAppIn(shop).pixel?.settings ?? "" };
  const end = await next.asMerchant(shop.domain, "/v1/order-tracking", { method: "DELETE" });
  expect(end.status).toBe(204);
  expect([shop.source.pixel, newAppIn(shop).pixel]).toEqual([undefined, undefined]);
  expect(shop.source.pixelWrites).toBe(pixelWrites);
  expect(shopify.mistakes).toEqual([]);
});

it("keeps the count in the new app when a person opens the old one again", {
  timeout: 90_000,
}, async () => {
  const shop = await newShop();
  const next = server.of(NEW);
  const state = async (app: typeof next, method = "GET") => {
    const answer = await app.asMerchant(shop.domain, "/v1/order-tracking", { method });
    return [answer.status, ((await answer.json()) as { state?: string }).state];
  };
  expect((await next.openApp(shop.domain)).status).toBe(200);
  await compareUntil(shop, () => expect(connectionOf(newAppIn(shop))).toBeDefined());
  // The server ignores an opening from before the last one, and the false token is 5 seconds old.
  await sleep(7000);
  expect((await server.openApp(shop.domain)).status).toBe(200);

  // The page of the new app is still open in a different tab.
  newAppIn(shop).canReadEvents = true;
  expect(await state(next, "PUT")).toEqual([200, "on"]);
  const onlyNew = () => {
    expect(newAppIn(shop)).toMatchObject({ canReadEvents: true, pixel: {} });
    expect([shop.source.pixel, shop.source.canReadEvents]).toEqual([undefined, false]);
  };
  onlyNew();
  expect(await state(next)).toEqual([200, "on"]);

  // Without a rule for all parts, a comparison and a start in the old app remove both pixels.
  shop.source.canReadEvents = true;
  shop.source.pixel = { id: gid("WebPixel", 9), settings: newAppIn(shop).pixel?.settings ?? "" };
  expect(await state(server.of(OLD), "PUT")).toEqual([200, "on"]);
  onlyNew();
  // The comparison also keeps the new app, although the old one has all that it needs.
  shop.source.canReadEvents = true;
  shop.source.pixel = { id: gid("WebPixel", 9), settings: newAppIn(shop).pixel?.settings ?? "" };
  const { metafieldReads } = shop.source;
  await compareUntil(shop, () =>
    expect(shop.source.metafieldReads).toBeGreaterThan(metafieldReads),
  );
  await sleep(1000);
  onlyNew();
});

it("continues with the new app after its first import failed", { timeout: 90_000 }, async () => {
  const [shop, wayBack] = await Promise.all([newShop(), newShop()]);
  const next = server.of(NEW);
  const stepOf = ({ domain }: Shop) =>
    database.run(`select client_id, state->>'step' from shopify_import where shop = '${domain}'`);
  // The operator did not enable the bulk queries of the new app.
  for (const each of [shop, wayBack]) {
    each.source.hasBulkAccess = false;
    expect((await next.openApp(each.domain)).status).toBe(200);
    await vi.waitFor(async () => expect(await stepOf(each)).toContain(`${NEW.id}|failed`), WAIT);
    each.source.hasBulkAccess = true;
  }
  // The server ignores an opening from before the last one, and the false token is 5 seconds old.
  await sleep(7000);

  // An opening of the old app starts the import again, but the new app keeps the work.
  expect((await server.openApp(shop.domain)).status).toBe(200);
  await vi.waitFor(async () => expect(await stepOf(shop)).toContain(`${NEW.id}|done`), WAIT);
  await compareUntil(shop, () => expect(connectionOf(newAppIn(shop))).toBeDefined());

  // This merchant gives up the new app, so the old one does the work again.
  expect((await next.uninstall(wayBack.domain)).status).toBe(200);
  await vi.waitFor(async () => {
    expect((await next.asMerchant(wayBack.domain, "/v1/store")).status).toBe(401);
  }, WAIT);
  expect((await server.openApp(wayBack.domain)).status).toBe(200);
  await vi.waitFor(async () => expect(await stepOf(wayBack)).toContain(`${OLD.id}|done`), WAIT);
});

it("asks for the permission of the new app before it orders a collection on Shopify again", {
  timeout: 90_000,
}, async () => {
  const shop = await newShop();
  const next = server.of(NEW);
  const order = async (app: typeof next, method: "GET" | "PUT") => {
    const path = method === "GET" ? "" : `/${encodeURIComponent(gid("Collection", 1))}`;
    const answer = await app.asMerchant(shop.domain, `/v1/collection-orders${path}`, { method });
    return { status: answer.status, body: method === "GET" ? await answer.json() : undefined };
  };
  const isWritten = { body: { permitted: true, collections: [{ state: "written" }] } };
  shop.source.canWrite = true;
  expect((await order(server.of(OLD), "PUT")).status).toBeLessThan(300);
  await vi.waitFor(
    async () => expect(await order(server.of(OLD), "GET")).toMatchObject(isWritten),
    WAIT,
  );

  // The old app keeps its permission, but the server now uses the new app.
  expect((await next.openApp(shop.domain)).status).toBe(200);
  expect(await order(next, "GET")).toMatchObject({ body: { permitted: false } });
  expect((await order(next, "PUT")).status).toBe(409);
  newAppIn(shop).canWrite = true;
  expect((await order(next, "PUT")).status).toBeLessThan(300);
  await vi.waitFor(async () => expect(await order(next, "GET")).toMatchObject(isWritten), WAIT);
});

it("tells about an app that the operator removed from the settings too early", {
  timeout: 90_000,
}, async () => {
  // A different database, because the usual server knows both apps and would do the work.
  await database.run("create database early");
  const url = database.url.replace(/[^/]*$/, "early");
  const pool = connectDatabase(url);
  const before = await makeServer(url, [OLD, NEW]);
  const after = await makeServer(url, [NEW]);
  try {
    await before.start();
    const moved = await newShop(before, url);
    const forgotten = await newShop(before, url);
    const id = await shopifyDriver.findStoreId(url, forgotten.domain);
    expect((await before.of(NEW).openApp(moved.domain)).status).toBe(200);
    const next = newAppIn(moved);
    next.canReadEvents = true;
    const count = (by: PrimrowServer, method: string) =>
      by.of(NEW).asMerchant(moved.domain, "/v1/order-tracking", { method });
    expect((await count(before, "PUT")).status).toBe(200);
    // Shopify did not delete the pixel of the old app.
    const pixel = { id: gid("WebPixel", 9), settings: next.pixel?.settings ?? "" };
    Object.assign(moved.source, { canReadEvents: true, pixel });
    // A shop with an import that waits gets no comparison.
    await vi.waitFor(async () => {
      const { rows } = await pool.query(
        "select state ->> 'step' as step, next_attempt_at as next from shopify_import",
      );
      expect(rows).toEqual([moved, forgotten].map(() => ({ step: "done", next: null })));
    }, WAIT);
    await before.crash();
    // A token of Shopify is good for one hour, also without the settings of its app.
    await pool.query("update shopify_installation set access_expires_at = now()");
    await after.start();

    // The present app stops. Only the merchant can stop the old one.
    const end = await count(after, "DELETE");
    const { error } = (await end.json()) as { error: string };
    expect([end.status, error]).toEqual([409, expect.stringContaining("Shopify admin")]);
    expect([next.pixel, next.canReadEvents]).toEqual([undefined, false]);
    expect(moved.source.pixel).toEqual(pixel);
    expect(await (await count(after, "GET")).json()).toEqual({ state: "off" });

    // The operator searches the ID of a store with a problem in the log.
    const reason = `The settings have no app registration ${OLD.id}`;
    await compareUntil(
      forgotten,
      () => expect(after.log).toContain(`The comparison of store ${id} stopped: ${reason}`),
      url,
    );
    expect(after.log).not.toContain(forgotten.domain);
  } finally {
    await Promise.all([before.crash(), after.crash(), pool.end()]);
  }
});
