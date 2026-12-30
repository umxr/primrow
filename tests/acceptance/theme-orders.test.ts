// UMA-315: a Shopify theme tells the cart and the orders of a shopper who used the search. A pixel of
// Shopify does this, because the theme has no part in the checkout.
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { driver as shopifyDriver } from "../../packages/shopify/src/acceptance-driver.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const WAIT = { timeout: 30_000 };
const PIXEL = new URL("../../extensions/pixel/src/index.js", import.meta.url);

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
/** Has the same stores, but no `PUBLIC_URL`. */
let withoutAddress: PrimrowServer;
let shops = 0;
/** Its pixel is on. */
let shop: Shop;
let script: string;

const newShop = () =>
  installShop(server, shopify, `orders-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [
      { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
      { id: 2, countries: ["FR"], currency: "EUR", rate: 1.2 },
    ],
    definitions: [],
    products: [{ id: 1, title: "Linen shirt" }],
    collections: [],
  });
/** Asks again and again, because the end of an import moves the next comparison to a later time. */
const compareUntil = ({ domain }: Shop, isTrue: () => void) =>
  vi.waitFor(
    async () => {
      await shopifyDriver.requestComparison(database.url, domain, "recent");
      isTrue();
    },
    { ...WAIT, interval: 500 },
  );
const connection = ({ source }: Shop) => source.appMetafields["primrow.connection"];
const isConnected = (one: Shop) =>
  compareUntil(one, () => expect(connection(one)).toContain(server.url));
const settings = ({ source }: Shop) => JSON.parse(source.pixel?.settings ?? "null");
async function track(one: Shop, method: string) {
  const answer = await one.send(method, "order-tracking");
  const text = await answer.text();
  return [answer.status, text && JSON.parse(text).state];
}

beforeAll(async () => {
  let engine: { url: string };
  [database, engine, shopify, script] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
    readFile(PIXEL, "utf8"),
  ]);
  const all = { TRUSTED_PROXIES: "1", ENCRYPTION_KEY: randomBytes(32).toString("base64") };
  const start = async (more: (url: string) => Record<string, string>) => {
    const one = await createPrimrowServer(database.url, shopify.url, engine.url, (url) => ({
      ...all,
      ...more(url),
    }));
    await one.start();
    return one;
  };
  server = await start((url) => ({ PUBLIC_URL: url }));
  withoutAddress = await start(() => ({}));
  shop = await newShop();
  shop.source.canReadEvents = true;
  await isConnected(shop);
  expect(await track(shop, "PUT")).toEqual([200, "on"]);
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), withoutAddress?.crash(), shopify?.close()]);
  await database?.stop();
});
beforeEach(() => database.run("delete from event"));

it("gives Shopify a pixel only with the permission, and takes both away again", async () => {
  const one = await newShop();
  await isConnected(one);
  expect(await track(one, "GET")).toEqual([200, "off"]);
  expect((await track(one, "PUT"))[0]).toBe(409);
  expect(one.source.pixelWrites).toBe(0);

  // The pixel needs both parts of the permission.
  one.source.canReadEvents = "write_pixels";
  expect(await track(one, "GET")).toEqual([200, "off"]);
  expect((await track(one, "PUT"))[0]).toBe(409);
  expect(one.source.pixelWrites).toBe(0);
  expect(await track(one, "DELETE")).toEqual([204, ""]);
  expect(one.source.canReadEvents).toBe(false);

  // The last comparison that this test asked for can still run, and it also turns the pixel on. So
  // Shopify refuses the pixel until the test saw the state before it.
  one.source.refusesPixel = true;
  one.source.canReadEvents = true;
  expect(await track(one, "GET")).toEqual([200, "waiting"]);
  one.source.refusesPixel = false;
  const { pixelWrites } = one.source;
  // Two persons can click at the same time.
  const both = await Promise.all([track(one, "PUT"), track(one, "PUT")]);
  expect(both).toEqual([
    [200, "on"],
    [200, "on"],
  ]);
  expect(await track(one, "GET")).toEqual([200, "on"]);
  // The pixel gets nothing that the theme does not show to each shopper.
  expect(settings(one)).toEqual(JSON.parse(connection(one) ?? ""));
  expect(await track(one, "PUT")).toEqual([200, "on"]);
  expect(one.source.pixelWrites - pixelWrites).toBe(1);

  expect(await track(one, "DELETE")).toEqual([204, ""]);
  expect([one.source.pixel, one.source.canReadEvents]).toEqual([undefined, false]);
  expect(await track(one, "GET")).toEqual([200, "off"]);
  expect(await track(one, "DELETE")).toEqual([204, ""]);
  // The app stays without a pixel, and it keeps its other permission.
  const { metafieldReads } = one.source;
  await compareUntil(one, () =>
    expect(one.source.metafieldReads).toBeGreaterThan(metafieldReads + 1),
  );
  expect([one.source.pixelWrites, one.source.canWrite]).toEqual([pixelWrites + 1, true]);
  expect(shopify.mistakes).toEqual([]);
}, 60_000);

it("leaves no pixel in the shop when a comparison runs while the merchant ends the count", async () => {
  const one = await newShop();
  await isConnected(one);
  one.source.canReadEvents = true;
  expect(await track(one, "PUT")).toEqual([200, "on"]);
  let release = () => {};
  const isReleased = new Promise<void>((resolve) => {
    release = resolve;
  });
  const isHeld = new Promise<void>((resolve) => {
    one.source.beforeRevoke = () => {
      resolve();
      return isReleased;
    };
  });
  // Shopify deleted the pixel, and the app still has the permission to make a new one.
  const stop = track(one, "DELETE");
  await isHeld;
  expect(one.source.pixel).toBeUndefined();
  // A different person starts the count again, but the permission of the merchant ends now.
  const start = track(one, "PUT");
  // The server waits 5 seconds for an answer of Shopify, so the hold must be shorter.
  for (let tries = 0; tries < 10 && !one.source.pixel; tries++) {
    await shopifyDriver.requestComparison(database.url, one.domain, "recent");
    await sleep(300);
  }
  release();
  expect(await stop).toEqual([204, ""]);
  expect((await start)[0]).toBe(409);
  expect([one.source.pixel, one.source.canReadEvents]).toEqual([undefined, false]);
  const { metafieldReads } = one.source;
  await compareUntil(one, () =>
    expect(one.source.metafieldReads).toBeGreaterThan(metafieldReads + 1),
  );
  expect(one.source.pixel).toBeUndefined();
  expect(shopify.mistakes).toEqual([]);
}, 60_000);

it("refuses a click when too many of the same store wait", async () => {
  const one = await newShop();
  await isConnected(one);
  one.source.canReadEvents = true;
  expect(await track(one, "PUT")).toEqual([200, "on"]);
  one.source.latency = 1000;
  // The helper of the shop sends a refused request again, so this test does not use it.
  const click = async () => {
    const headers = { authorization: `Bearer ${one.secretKey}` };
    const answer = await fetch(`${server.url}/v1/order-tracking`, { method: "PUT", headers });
    return [answer.status, answer.headers.get("retry-after")];
  };
  const answers = await Promise.all(Array.from({ length: 6 }, click));
  one.source.latency = 0;
  expect(answers).toContainEqual([200, null]);
  expect(answers).toContainEqual([429, "1"]);
  for (const answer of answers)
    expect([
      [200, null],
      [429, "1"],
    ]).toContainEqual(answer);
  expect(await click()).toEqual([200, null]);
}, 60_000);

it("keeps the pixel correct", async () => {
  const one = await newShop();
  // The merchant gives the permission before the theme has its connection.
  one.source.refusesMetafields = true;
  one.source.canReadEvents = true;
  expect(await track(one, "PUT")).toEqual([200, "waiting"]);
  one.source.refusesMetafields = false;
  await compareUntil(one, () => expect(settings(one)).toMatchObject({ url: server.url }));
  const { id } = one.source.pixel ?? {};

  // The merchant deletes the key of the theme.
  const { key: old } = settings(one);
  const { keys } = (await (await one.send("GET", "keys")).json()) as {
    keys: { id: string; key?: string }[];
  };
  const used = keys.find(({ key }) => key === old);
  const path = `/v1/keys/${used?.id}`;
  expect((await server.asMerchant(one.domain, path, { method: "DELETE" })).status).toBe(204);
  await compareUntil(one, () => expect(settings(one).key).not.toBe(old));
  expect(settings(one)).toEqual(JSON.parse(connection(one) ?? ""));
  expect(one.source.pixel?.id).toBe(id);

  one.source.pixel = undefined;
  await compareUntil(one, () => expect(settings(one)).toMatchObject({ url: server.url }));

  // The pixel has the address from before a change of `PUBLIC_URL`. A late comparison can correct it
  // before the test sees the state, so Shopify refuses this until then.
  one.source.refusesPixel = true;
  one.source.pixel = {
    id: "1",
    settings: JSON.stringify({ ...settings(one), url: "https://old.example.com" }),
  };
  expect(await track(one, "GET")).toEqual([200, "waiting"]);
  one.source.refusesPixel = false;
  await compareUntil(one, () => expect(settings(one).url).toBe(server.url));
}, 90_000);

it("tells when Shopify refuses, and when the server cannot make a pixel", async () => {
  const one = await newShop();
  await isConnected(one);
  one.source.canReadEvents = true;
  one.source.refusesPixel = true;
  expect((await track(one, "PUT"))[0]).toBe(502);
  one.source.refusesPixel = false;
  expect(await track(one, "PUT")).toEqual([200, "on"]);
  one.source.refusesPixel = true;
  expect((await track(one, "DELETE"))[0]).toBe(502);
  // The pixel still operates, so the app must keep the permission to stop it later.
  expect(await track(one, "GET")).toEqual([200, "on"]);

  for (const method of ["GET", "PUT", "DELETE"]) {
    const headers = { authorization: `Bearer ${one.secretKey}` };
    const answer = await fetch(`${withoutAddress.url}/v1/order-tracking`, { method, headers });
    expect(answer.status).toBe(501);
  }
}, 60_000);

interface Discount {
  currency?: string;
  /** For the full order. The price of a line contains only a discount for this line. */
  discount?: number;
}
/** What the browser of one shopper keeps. */
type Storage = Map<string, string>;
const VISIT = "primrow:session";
const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;
const newVisit = (time = Date.now(), country: string | undefined = "GB") => ({
  id: randomUUID(),
  time,
  searches: { "search en linen": randomUUID() },
  country,
});
const storageWith = (visit: unknown): Storage => new Map([[VISIT, JSON.stringify(visit)]]);

/**
 * Runs the pixel as Shopify does on each page: in a sandbox that has JavaScript, but only the few
 * functions of a browser that Shopify promises. Gives the function that sends an event of Shopify.
 */
function openPage(storage: Storage) {
  const subscribed = new Map<string, (event: object) => Promise<void>>();
  const statuses: number[] = [];
  const functions = {
    console,
    ...{ setTimeout, clearTimeout, setInterval, clearInterval },
    async fetch(url: string, init: RequestInit) {
      // A page that closes stops each other request.
      expect(init.keepalive).toBe(true);
      const answer = await fetch(url, init);
      statuses.push(answer.status);
      return answer;
    },
  };
  const api = {
    analytics: {
      subscribe: (name: string, run: (event: object) => Promise<void>) => subscribed.set(name, run),
    },
    browser: {
      localStorage: {
        getItem: async (name: string) => storage.get(name) ?? null,
        setItem: async (name: string, value: string) => void storage.set(name, value),
      },
    },
    settings: settings(shop),
  };
  runInNewContext(script, {
    ...functions,
    self: functions,
    shopify: {
      extend(name: string, start: (all: typeof api) => void) {
        expect(name).toBe("WebPixel::Render");
        start(api);
      },
    },
  });
  const send = async (name: string, data: object) => {
    await subscribed.get(name)?.({ id: randomUUID(), name, data });
    return statuses;
  };
  return {
    addToCart: (id: string | null, quantity = 1) =>
      send("product_added_to_cart", { cartLine: { merchandise: { product: { id } }, quantity } }),
    /** The subtotal is the sum of the lines, less a discount for the full order. */
    order: (
      lines: [id: string | null, quantity: number, amount: number][],
      { currency = "GBP", discount = 0, ...more }: Record<string, unknown> & Discount = {},
    ) => {
      const sum = lines.reduce((all, [, , amount]) => all + amount, 0);
      return send("checkout_completed", {
        checkout: {
          order: { id: "order-N1042" },
          email: "shopper@example.com",
          currencyCode: currency,
          subtotalPrice: { amount: sum - discount, currencyCode: currency },
          lineItems: lines.map(([id, quantity, amount]) => ({
            // The price of one piece, without a discount.
            variant: { product: { id }, price: { amount: 50, currencyCode: currency } },
            quantity,
            finalLinePrice: { amount, currencyCode: currency },
          })),
          ...more,
        },
      });
    },
    send,
  };
}
type Line = Record<string, unknown>;
async function lines(): Promise<Line[]> {
  const rows = await database.run(
    "select json_strip_nulls(to_json(event)) from event order by at, type, line",
  );
  return rows
    .split("\n")
    .filter(Boolean)
    .map((row) => JSON.parse(row));
}

it("tells the cart and the order of a visit, but not who the shopper is", async () => {
  const visit = newVisit(minutesAgo(20));
  const storage = storageWith(visit);
  expect(await openPage(storage).addToCart("1", 2)).toEqual([204]);
  // The shopper needs 20 more minutes. The cart made the visit longer.
  const { time, ...others } = JSON.parse(storage.get(VISIT) ?? "");
  expect(others).toEqual({ id: visit.id, searches: visit.searches, country: "GB" });
  expect(Date.now() - time).toBeLessThan(5000);
  storage.set(VISIT, JSON.stringify({ ...others, time: time - 20 * 60_000 }));
  // 0.1 + 0.2 has 17 digits.
  const ordered = openPage(storage).order([
    ["1", 2, 0.1 + 0.2],
    [gid("Product", 7), 1, 1250],
  ]);
  expect(await ordered).toEqual([204]);

  const all = await lines();
  const session = visit.id;
  const market = { market_id: gid("Market", 1) };
  expect(all).toMatchObject([
    { type: "cart", session, ...market, product_id: gid("Product", 1), quantity: 2 },
    { type: "order", session, ...market, product_id: gid("Product", 1), quantity: 2, amount: 0.3 },
    { type: "order", session, product_id: gid("Product", 7), amount: 1250, currency: "GBP" },
  ]);
  expect(JSON.stringify(all)).not.toMatch(/N1042|example\.com/);
});

it("tells the order in the market and the currency of the shopper", async () => {
  const visit = newVisit(Date.now(), "FR");
  await openPage(storageWith(visit)).order([["1", 1, 24]], { currency: "EUR" });
  expect(await lines()).toMatchObject([{ market_id: gid("Market", 2), currency: "EUR" }]);
});

it("tells what the shopper pays, also with a discount for the full order", async () => {
  const told = async (order: (page: ReturnType<typeof openPage>) => Promise<number[]>) => {
    await database.run("delete from event");
    expect(await order(openPage(storageWith(newVisit())))).toEqual([204]);
    return (await lines()).map(({ product_id, amount, currency }) => [
      String(product_id).replace(/.*\//, ""),
      amount,
      currency,
    ]);
  };
  const two: [string, number, number][] = [
    ["1", 2, 80],
    ["2", 1, 20],
  ];
  // Each line has its part of the discount.
  expect(await told((page) => page.order(two, { discount: 50 }))).toEqual([
    ["1", 40, "GBP"],
    ["2", 10, "GBP"],
  ]);
  expect(await told((page) => page.order(two, { discount: 100 }))).toEqual([
    ["1", 0, "GBP"],
    ["2", 0, "GBP"],
  ]);
  // A gift that the merchant wrote by hand also has a part.
  const gift: [null, number, number] = [null, 1, 100];
  expect(await told((page) => page.order([...two, gift], { discount: 100 }))).toEqual([
    ["1", 40, "GBP"],
    ["2", 10, "GBP"],
  ]);
  expect(await told((page) => page.order([["1", 3, 10]], { discount: 1 / 3 }))).toEqual([
    ["1", 9.6667, "GBP"],
  ]);
  // A subtotal that is higher than its lines does not make a product more expensive.
  expect(await told((page) => page.order(two, { discount: -20 }))).toEqual([
    ["1", 80, "GBP"],
    ["2", 20, "GBP"],
  ]);
  // Lines without a price.
  expect(await told((page) => page.order([["1", 1, 0]]))).toEqual([["1", 0, "GBP"]]);
  // Shopify does not promise these values.
  const amount = (value: number) => ({ amount: value, currencyCode: "GBP" });
  expect(await told((page) => page.order(two, { subtotalPrice: null }))).toEqual([
    ["1", 80, "GBP"],
    ["2", 20, "GBP"],
  ]);
  expect(await told((page) => page.order(two, { currencyCode: null }))).toEqual([
    ["1", 80, "GBP"],
    ["2", 20, "GBP"],
  ]);
  const nothing = { currencyCode: null, subtotalPrice: null };
  expect(await told((page) => page.order(two, nothing)), "no currency").toEqual([
    ["1", 80, "XXX"],
    ["2", 20, "XXX"],
  ]);
  const variant = { product: { id: "1" }, price: amount(50) };
  const lineItems = [{ variant, quantity: 2 }];
  const more = { lineItems, subtotalPrice: amount(75) };
  expect(await told((page) => page.order([], more))).toEqual([["1", 75, "GBP"]]);
});

it("tells all products of a large order, and leaves out a product without an ID", async () => {
  const products = Array.from({ length: 205 }, (_, at) => String(at + 1));
  const page = openPage(storageWith(newVisit()));
  const statuses = await page.order([
    [null, 1, 5],
    ...products.map((id): [string, number, number] => [id, 1, 10]),
  ]);
  expect(statuses).toEqual([204, 204, 204]);
  const told = (await lines()).map(({ product_id }) => product_id);
  expect(told.toSorted()).toEqual(products.map((id) => gid("Product", Number(id))).toSorted());
});

it.each<[string, Storage]>([
  ["did not search", new Map()],
  ["searched more than 30 minutes before", storageWith(newVisit(minutesAgo(31)))],
  ["has an entry of a different script", new Map([[VISIT, "{"]])],
  ["has an empty entry", storageWith(null)],
  ["has an entry without a time", storageWith({ id: randomUUID() })],
])("tells nothing about a shopper who %s", async (_, storage) => {
  const before = [...storage];
  const page = openPage(storage);
  expect(await page.addToCart("1")).toEqual([]);
  expect(await page.order([["1", 1, 10]])).toEqual([]);
  expect([...storage]).toEqual(before);
});

it("tells nothing without a product, and does not disturb the shop when Primrow is away", async () => {
  const storage = storageWith(newVisit());
  const page = openPage(storage);
  expect(await page.addToCart(null)).toEqual([]);
  expect(await page.send("product_added_to_cart", { cartLine: null })).toEqual([]);
  expect(await page.order([[null, 1, 10]])).toEqual([]);
  const { settings: present } = shop.source.pixel ?? {};
  shop.source.pixel = {
    id: "1",
    settings: JSON.stringify({ url: "http://127.0.0.1:1", key: "a" }),
  };
  try {
    expect(await openPage(storage).addToCart("1")).toEqual([]);
  } finally {
    shop.source.pixel = { id: "1", settings: present ?? "" };
  }
});
