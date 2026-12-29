// UMA-315: a storefront tells Primrow what a shopper did, but only with the consent of the shopper.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectDatabase } from "../../apps/server/src/database.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";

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
let shop: Shop;
let shoppers = 0;

beforeAll(async () => {
  let engine: { url: string };
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, "events.myshopify.com", STORE);
  // A store without products also gives 200. An event needs the markets, which come before the products.
  await waitUntil(async () => {
    const answer = await shop.search("search", { q: "snow" });
    return answer.ok && ((await answer.json()) as { total: number }).total === 1;
  });
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

async function waitUntil(isReady: () => Promise<boolean>) {
  for (let tries = 0; !(await isReady()); tries++) {
    if (tries === 100) throw new Error("The server is not ready");
    await sleep(200);
  }
}

const visit = () => ({ consent: true, session: randomUUID(), country: "GB" });
const searched = (changes: object = {}) => ({
  id: randomUUID(),
  type: "search",
  text: "snow",
  locale: "en",
  total: 1,
  ...changes,
});

/** Sends a body as a page of a storefront does. The browser needs no permission for this type. */
const send = (body: object, { address = `10.1.0.${++shoppers}`, key = shop.publicKey } = {}) =>
  fetch(`${server.url}/v1/events?key=${key}`, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=UTF-8", "x-forwarded-for": address },
    body: JSON.stringify(body),
  });
const statusOf = async (body: object) => (await send(body)).status;

/** The events of a session, without the columns that have no value. */
async function eventsOf(session: string) {
  const rows = await database.run(
    `select json_strip_nulls(to_json(event)) from event where session = '${session}' order by type, line`,
  );
  return rows
    .split("\n")
    .filter(Boolean)
    .map((row) => JSON.parse(row));
}

describe("an event with consent", () => {
  it("keeps a search, a click, a product in the cart and an order", async () => {
    const body = visit();
    const search = searched({ text: " Snow  Shovel " });
    const product = gid("Product", 1);
    const answer = await send({
      ...body,
      events: [
        search,
        { id: randomUUID(), type: "click", search: search.id, product, position: 1 },
        { id: randomUUID(), type: "cart", product, quantity: 2 },
        {
          id: randomUUID(),
          type: "order",
          currency: "GBP",
          products: [
            { product, quantity: 2, amount: "19.90" },
            { product: gid("Product", 2), quantity: 1, amount: "5.00" },
          ],
        },
      ],
    });
    expect(answer.status).toBe(204);
    // The page of the storefront is on a different origin.
    expect(answer.headers.get("access-control-allow-origin")).toBe("*");

    const market_id = gid("Market", 1);
    expect(await eventsOf(body.session)).toMatchObject([
      { type: "cart", market_id, product_id: product, quantity: 2 },
      { type: "click", market_id, product_id: product, position: 1, search_id: search.id },
      { type: "order", product_id: product, quantity: 2, amount: 19.9, currency: "GBP" },
      { type: "order", product_id: gid("Product", 2), quantity: 1, amount: 5, currency: "GBP" },
      { type: "search", market_id, id: search.id, text: "snow shovel", locale: "en", total: 1 },
    ]);
  });

  it("keeps an order in a currency that it does not know, but not the name of the currency", async () => {
    const body = visit();
    const order = (currency: string) => {
      const products = [{ product: gid("Product", 1), quantity: 1, amount: "20.00" }];
      return { id: randomUUID(), type: "order", currency, products };
    };
    // Shopify has a code with 4 letters. The other one does not exist.
    for (const currency of ["USDC", "QQQ"]) {
      expect(await statusOf({ ...body, events: [order(currency)] }), currency).toBe(204);
    }
    const unknown = { type: "order", amount: 20, currency: "XXX" };
    expect(await eventsOf(body.session)).toMatchObject([unknown, unknown]);
    // This is a fault in a program.
    expect(await statusOf({ ...body, events: [order("gbp")] })).toBe(400);
  });

  it("counts a second attempt only one time", async () => {
    const body = { ...visit(), events: [searched()] };
    expect([await statusOf(body), await statusOf(body)]).toEqual([204, 204]);
    expect(await eventsOf(body.session)).toHaveLength(1);
  });

  it("accepts a suggestion that the shopper opened, without a number of products", async () => {
    const body = visit();
    const events = ["Snow", "020 7946 0958"].map((text) => searched({ text, total: undefined }));
    expect(await statusOf({ ...body, events })).toBe(204);
    const saved = await eventsOf(body.session);
    expect(saved).toHaveLength(2);
    for (const event of saved) expect(event).not.toHaveProperty("total");
    // Primrow does not know if a product has this number.
    expect(saved.flatMap(({ text }) => text ?? [])).toEqual(["snow"]);
  });

  it("accepts the usual content type and a secret key of a server", async () => {
    const body = { ...visit(), events: [searched()] };
    expect((await shop.send("POST", "events", body)).status).toBe(204);
    expect(await eventsOf(body.session)).toHaveLength(1);
  });
});

describe("without consent", () => {
  it("keeps nothing", async () => {
    const { session, country } = visit();
    const events = [searched()];
    for (const consent of [undefined, false, "true", 1, null]) {
      expect(await statusOf({ consent, session, country, events }), `${consent}`).toBe(400);
    }
    expect(await eventsOf(session)).toEqual([]);
    expect(await database.dump()).not.toContain(session);
  });
});

describe("personal data", () => {
  it("refuses each field that Primrow does not know, and each session that is not random", async () => {
    const body = visit();
    const events = [searched()];
    expect(await statusOf({ ...body, events, email: "ann@example.com" })).toBe(400);
    expect(await statusOf({ ...body, events: [searched({ customer: "Ann" })] })).toBe(400);
    expect(await statusOf({ ...body, events, session: "ann@example.com" })).toBe(400);
    expect(await eventsOf(body.session)).toEqual([]);
  });

  it("counts a search with an address or a telephone number, but does not keep its text", async () => {
    const body = visit();
    const texts = [
      ["ann@example.com", 0],
      ["order of ann@example.com", 3],
      ["+44 20 7946 0958", 0],
      ["(020) 7946-0958", 0],
      // A barcode finds its product.
      ["5012345678900", 1],
      ["iphone 15 256", 0],
    ] as const;
    const events = texts.map(([text, total]) => searched({ text, total }));
    expect(await statusOf({ ...body, events })).toBe(204);
    const saved = await eventsOf(body.session);
    expect(saved).toHaveLength(texts.length);
    const kept = saved.flatMap(({ text }) => text ?? []);
    expect(kept.toSorted()).toEqual(["5012345678900", "iphone 15 256"]);
    // The number with each separator. A random ID can contain "7946" alone.
    expect(await database.dump()).not.toMatch(/ann@example|7946\D?0958/);
  });

  it("does not keep the address of the shopper", async () => {
    const address = "203.0.113.77";
    expect((await send({ ...visit(), events: [searched()] }, { address })).status).toBe(204);
    expect(await database.dump()).not.toContain(address);
    expect(server.log).not.toContain(address);
  });
});

it("refuses an incorrect request, and keeps no part of it", async () => {
  const body = visit();
  const good = searched();
  const product = gid("Product", 1);
  const wrong: object[] = [
    good,
    // These have the time or the name of something, so they are not random.
    searched({ id: "c232ab00-9414-11ec-b3c8-9f6bdeced846" }),
    searched({ id: "00000000-0000-0000-0000-000000000000" }),
    searched({ text: " " }),
    searched({ locale: "ann@example.com" }),
    { id: randomUUID(), type: "cart", product: "ann@example.com", quantity: 1 },
    {
      id: randomUUID(),
      type: "order",
      currency: "GBP",
      products: [{ product, quantity: 1, amount: "5", customer: "Ann" }],
    },
    searched({ type: "view" }),
    searched({ id: "1" }),
    searched({ total: -1 }),
    searched({ text: "x".repeat(201) }),
    // PostgreSQL cannot keep this character.
    searched({ text: "a\u0000b" }),
    { id: randomUUID(), type: "cart", product, quantity: 0 },
    { id: randomUUID(), type: "click", product, position: 1 },
    {
      ...{ id: randomUUID(), type: "click", product, position: 1 },
      search: "c232ab00-9414-11ec-b3c8-9f6bdeced846",
    },
    {
      id: randomUUID(),
      type: "order",
      currency: "GBP",
      products: [{ product, quantity: 1, amount: "-5" }],
    },
  ];
  for (const event of wrong) {
    expect(await statusOf({ ...body, events: [good, event] }), JSON.stringify(event)).toBe(400);
  }
  // The limit of a shopper would refuse so many lines each time, also after a pause.
  const line = { product: "1", quantity: 1, amount: "1" };
  const large = () => {
    const products = Array.from({ length: 100 }, () => line);
    return { id: randomUUID(), type: "order", currency: "GBP", products };
  };
  expect(await statusOf({ ...body, events: [large(), large(), good] })).toBe(400);
  expect(await statusOf({ ...visit(), events: [large(), large()] })).toBe(204);
  expect(await statusOf({ ...body, events: [] })).toBe(400);
  expect(await statusOf({ ...body, country: undefined, events: [good] })).toBe(400);
  expect(await statusOf({ ...body, country: undefined, market: "other", events: [good] })).toBe(
    400,
  );
  expect(await statusOf({ ...body, market: gid("Market", 1), events: [good] })).toBe(400);
  expect((await send({ ...body, events: [good] }, { key: "pk_wrong" })).status).toBe(401);
  expect((await send({ ...body, events: [good], text: "x".repeat(60_000) })).status).toBe(413);
  expect(await eventsOf(body.session)).toEqual([]);
});

it("limits the events of one shopper, and not those of the others", async () => {
  const events = () => Array.from({ length: 20 }, () => searched());
  const address = "10.2.0.1";
  const answers = await Promise.all(
    Array.from({ length: 40 }, () => send({ ...visit(), events: events() }, { address })),
  );
  expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([204, 429]));
  for (const { status, headers } of answers) {
    if (status === 429) expect(Number(headers.get("retry-after"))).toBeGreaterThan(0);
  }
  expect(await statusOf({ ...visit(), events: events() })).toBe(204);
  // The searches of this shopper continue.
  const search = `${server.url}/v1/search?key=${shop.publicKey}&country=GB&locale=en&q=snow`;
  expect((await fetch(search, { headers: { "x-forwarded-for": address } })).status).toBe(200);
});

it("lets a page of a different site send the usual content type", async () => {
  const answer = await fetch(`${server.url}/v1/events`, {
    method: "OPTIONS",
    headers: {
      origin: "https://shop.example.com",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    },
  });
  expect(answer.headers.get("access-control-allow-origin")).toBe("*");
  expect(answer.headers.get("access-control-allow-methods")).toContain("POST");
  expect(answer.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
    "content-type",
  );
});

it("answers a merchant while the events wait for the database", async () => {
  const pool = connectDatabase(database.url);
  const client = await pool.connect();
  await client.query("begin; lock table event");
  // More requests than a merchant has connections.
  const waiting = Array.from({ length: 30 }, () => send({ ...visit(), events: [searched()] }));
  try {
    await sleep(300);
    const signal = AbortSignal.timeout(3000);
    const headers = { authorization: `Bearer ${shop.secretKey}` };
    expect((await fetch(`${server.url}/v1/keys`, { headers, signal })).status).toBe(200);
  } finally {
    await client.query("rollback");
    client.release();
    await pool.end();
  }
  await Promise.all(waiting);
});

it("deletes the events after 90 days, and all events with the store", async () => {
  const [old, young] = [visit(), visit()];
  for (const body of [old, young])
    expect(await statusOf({ ...body, events: [searched()] })).toBe(204);
  const age = (session: string, days: number) =>
    database.run(
      `update event set at = now() - interval '${days} days' where session = '${session}'`,
    );
  await age(old.session, 91);
  await age(young.session, 89);
  await server.stop();
  await server.start();
  await waitUntil(async () => (await eventsOf(old.session)).length === 0);
  expect(await eventsOf(young.session)).toHaveLength(1);

  const other = await installShop(server, shopify, "events-gone.myshopify.com", STORE);
  const body = { ...visit(), events: [searched()] };
  await waitUntil(async () => (await send(body, { key: other.publicKey })).status === 204);
  expect(await eventsOf(body.session)).toHaveLength(1);
  // The import can still write, and it also locks its row before the store.
  await database.run(
    `select from shopify_import where shop = '${other.domain}' for update;
     delete from store using shopify_shop where store.id = store_id and domain = '${other.domain}'`,
  );
  expect(await eventsOf(body.session)).toEqual([]);
  expect(await eventsOf(young.session)).toHaveLength(1);
}, 60_000);
