// A stranger without a key or a secret cannot stop the requests of the others.
import { createHmac, randomBytes } from "node:crypto";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { sendMany } from "./requests.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const TEST_MS = 60_000;
const DOMAIN = "strangers.myshopify.com";
const STRANGER = "192.0.2.1";

let database: TestDatabase;
let shopify: FalseShopify;
/** One proxy is in front of this server, and tells the address of each client. */
let server: PrimrowServer;
/** The owner of this server did not tell about the proxy. */
let withoutSetting: PrimrowServer;
let shop: Shop;

beforeAll(async () => {
  [database, shopify] = await Promise.all([startPostgres(), startFalseShopify()]);
  const settings = {
    TRUSTED_PROXIES: "1",
    // The first app changes its secret now. The second app is on no shop.
    SHOPIFY_APPS: "app-id:app-secret,app-id:other-app-secret,second-app:second-secret",
  };
  server = await createPrimrowServer(database.url, shopify.url, undefined, settings);
  await server.start();
  withoutSetting = await createPrimrowServer(database.url, shopify.url);
  shop = await installShop(server, shopify, DOMAIN, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [],
    collections: [],
  });
}, 300_000);

afterAll(async () => {
  await Promise.all([server?.crash(), withoutSetting?.crash(), shopify?.close()]);
  await database?.stop();
});

async function makeSecretKey() {
  const body = JSON.stringify({ type: "secret", name: "Test" });
  const made = await server.asMerchant(DOMAIN, "/v1/keys", { method: "POST", body });
  return ((await made.json()) as { key: string }).key;
}

async function readStore(key: string, address: string) {
  const headers = { authorization: `Bearer ${key}`, "x-forwarded-for": address };
  const response = await fetch(`${server.url}/v1/store`, { headers });
  await response.arrayBuffer();
  return response;
}

it("accepts the correct keys while one address sends many wrong keys", {
  timeout: TEST_MS,
}, async () => {
  // The server never saw these keys, as after a restart.
  const correct = await Promise.all(Array.from({ length: 15 }, makeSecretKey));
  const wrong: string[] = [];
  const attack = (requests: number) =>
    sendMany(requests, () => {
      const key = `sk_${randomBytes(24).toString("base64url")}`;
      wrong.push(key);
      return readStore(key, STRANGER);
    });

  const first = await attack(600);
  const attacks = [];
  const answers = [];
  for (const [index, key] of correct.entries()) {
    attacks.push(attack(30));
    answers.push(readStore(key, `198.51.100.${index}`));
    await sleep(100);
  }
  const statuses = (await Promise.all(answers)).map(({ status }) => status);
  expect(statuses).toEqual(correct.map(() => 200));

  const refused = [...first, ...(await Promise.all(attacks)).flat()].filter(
    ({ status }) => status !== 401,
  );
  expect(refused.length).toBeGreaterThan(600);
  for (const { status, headers } of refused) {
    expect(status).toBe(429);
    expect(Number(headers.get("retry-after"))).toBeGreaterThan(0);
  }
  expect((await readStore(correct[0] as string, STRANGER)).status, "a known key").toBe(200);
  for (const text of [STRANGER, ...wrong]) expect(server.log).not.toContain(text);
});

it("accepts the correct keys while many networks of one customer send wrong keys", {
  timeout: TEST_MS,
}, async () => {
  const correct = await Promise.all(Array.from({ length: 10 }, makeSecretKey));
  let network = 0;
  const attack = (requests: number) =>
    sendMany(requests, () => {
      network++;
      const key = `sk_${randomBytes(24).toString("base64url")}`;
      return readStore(key, `2001:db8:1:${network.toString(16)}::1`);
    });
  const attacks = [attack(600)];
  const answers = [];
  for (const [index, key] of correct.entries()) {
    attacks.push(attack(60));
    answers.push(readStore(key, `198.51.100.${100 + index}`));
    await sleep(100);
  }
  const statuses = (await Promise.all(answers)).map(({ status }) => status);
  expect(statuses).toEqual(correct.map(() => 200));
  const wrong = (await Promise.all(attacks)).flat().map(({ status }) => status);
  expect(wrong).toContain(429);
  expect(wrong.filter((status) => status !== 401 && status !== 429)).toEqual([]);
});

const UNKNOWN_SHOP = "unknown.myshopify.com";

function sendWebhook(address: string, secret: string, count = 1, to = server, shop = UNKNOWN_SHOP) {
  const body = JSON.stringify({ shop_domain: shop });
  const signature = createHmac("sha256", secret).update(body).digest("base64");
  const send = async () => {
    const response = await fetch(`${to.url}/shopify/webhooks`, {
      method: "POST",
      headers: {
        "x-forwarded-for": address,
        "x-shopify-topic": "customers/redact",
        "x-shopify-shop-domain": shop,
        "x-shopify-hmac-sha256": signature,
      },
      body,
    });
    await response.arrayBuffer();
    return response.status;
  };
  return sendMany(count, send);
}
const webhooksOfShopify = (address: string, count?: number, to?: PrimrowServer) =>
  sendWebhook(address, "app-secret", count, to);

/**
 * Sends wrong webhooks before each try, because the limit permits a new one after 100 ms. The try waits
 * for their answers: together with them, it can be first, also when it is the last one that we send.
 */
async function waitForRefusal(address: string, shop: string, send: () => Promise<number>) {
  for (let tries = 0; tries < 50; tries++) {
    await sendWebhook(address, "wrong", 20, server, shop);
    const status = await send();
    if (status === 429) return;
    expect([200, 401]).toContain(status);
  }
  throw new Error("The server refused no webhook");
}

/** Gives the status that the server sends before it has the full body, or 0 after some time. */
function sendPart(address: string) {
  return new Promise<number>((resolve) => {
    const headers = { "x-forwarded-for": address, "content-length": 1000 };
    const one = request(`${server.url}/shopify/webhooks`, {
      ...{ method: "POST", headers, agent: false, timeout: 1000 },
    });
    const end = (status: number) => {
      one.destroy();
      resolve(status);
    };
    one.on("response", ({ statusCode = 0 }) => end(statusCode));
    one.on("timeout", () => end(0));
    one.on("error", () => end(0));
    one.write("x");
  });
}

it("refuses the webhooks of an address that sends many wrong signatures", {
  timeout: TEST_MS,
}, async () => {
  const address = "192.0.2.10";
  const first = await sendWebhook(address, "wrong", 100);
  expect(new Set(first)).toEqual(new Set([401]));
  await waitForRefusal(address, UNKNOWN_SHOP, async () => {
    return (await sendWebhook(address, "wrong"))[0] as number;
  });
  await waitForRefusal(address, UNKNOWN_SHOP, async () => (await sendPart(address)) || 200);

  expect(await webhooksOfShopify("192.0.2.11"), "a different address").toEqual([200]);
  expect(server.log).not.toContain(address);
  await sleep(1000);
  expect(await sendWebhook(address, "wrong"), "after a quiet time").toEqual([401]);
});

it("accepts each correct webhook of a known shop from an address with too many wrong ones", {
  timeout: TEST_MS,
}, async () => {
  // All stores share the addresses of Shopify, also those that use a different server.
  const address = "192.0.2.12";
  const send = (secret: string, shop: string, count = 1) =>
    sendWebhook(address, secret, count, server, shop);
  const one = (secret: string, shop: string) => async () => (await send(secret, shop))[0] as number;
  // The correct webhooks use nothing of the limit, so it permits this number of wrong ones.
  expect(new Set(await send("app-secret", DOMAIN, 500))).toEqual(new Set([200]));
  expect(new Set(await send("wrong", DOMAIN, 90))).toEqual(new Set([401]));

  for (const shop of [UNKNOWN_SHOP, DOMAIN]) {
    await waitForRefusal(address, shop, one("wrong", shop));
    const [correct, other] = await Promise.all([
      send("app-secret", DOMAIN, 100),
      send("other-app-secret", DOMAIN, 10),
      send("wrong", shop, 100),
    ]);
    expect(new Set(correct)).toEqual(new Set([200]));
    expect(new Set(other), "the other secret of the app").toEqual(new Set([200]));
  }
  // Shopify sends these again. They have no work, because the server knows no installation.
  await waitForRefusal(address, DOMAIN, one("app-secret", UNKNOWN_SHOP));
  await waitForRefusal(address, DOMAIN, one("second-secret", DOMAIN));

  await sleep(1000);
  expect(await send("app-secret", UNKNOWN_SHOP), "after a quiet time").toEqual([200]);
  expect(await send("second-secret", DOMAIN)).toEqual([200]);
});

it("looks at the limit again after the body of a webhook", { timeout: TEST_MS }, async () => {
  const address = "192.0.2.14";
  const body = { shop_domain: DOMAIN };
  // This app is not on the shop, so the server tries its secret only below the limit.
  const signature = createHmac("sha256", "second-secret").update(JSON.stringify(body));
  const headers = {
    "x-forwarded-for": address,
    "x-shopify-topic": "customers/redact",
    "x-shopify-shop-domain": DOMAIN,
    "x-shopify-hmac-sha256": signature.digest("base64"),
  };
  const held = await Promise.all(
    Array.from({ length: 10 }, () => server.hold("/shopify/webhooks", "POST", body, { headers })),
  );
  await sendWebhook(address, "wrong", 200, server, DOMAIN);
  const statuses = [];
  for (const finish of held) {
    const [status] = await Promise.all([
      finish(),
      sendWebhook(address, "wrong", 20, server, DOMAIN),
    ]);
    statuses.push(status);
  }
  expect(statuses).toContain(429);
});

it("tells once in the log that the setting for the proxy is absent", {
  timeout: TEST_MS,
}, async () => {
  const count = () => withoutSetting.log.split("TRUSTED_PROXIES").length - 1;
  await withoutSetting.start();
  expect(count(), "no proxy").toBe(0);
  const request = () =>
    fetch(`${withoutSetting.url}/healthz`, { headers: { "x-forwarded-for": STRANGER } });
  for (let i = 0; i < 3; i++) await request();
  await expect.poll(count).toBe(1);
  await sleep(200);
  expect(count()).toBe(1);
  expect(withoutSetting.log).not.toContain(STRANGER);

  // All clients look like one, so a stranger must not stop the webhooks of Shopify.
  await sendWebhook(STRANGER, "wrong", 300, withoutSetting);
  expect(await webhooksOfShopify("192.0.2.13", 1, withoutSetting)).toEqual([200]);

  await withoutSetting.crash();
  await withoutSetting.start();
  await request();
  // Each start tells it.
  await expect.poll(count).toBe(2);
  expect(server.log).not.toContain("TRUSTED_PROXIES");
});

it("tells the browsers and the proxies to keep no answer for a merchant", async () => {
  const wrongKey = `sk_${randomBytes(24).toString("base64url")}`;
  const idToken = server.idToken(DOMAIN);
  const search = "/v1/search?market=1&locale=en";
  for (const [method, path, headers] of [
    ["GET", "/v1/store", { authorization: `Bearer ${shop.secretKey}` }],
    ["GET", "/v1/store", { authorization: `Bearer ${wrongKey}` }],
    ["GET", "/v1/store", { authorization: `Bearer ${idToken}` }],
    ["GET", "/v1/store", { cookie: "primrow_session=wrong" }],
    ["GET", "/v1/collections?limit=wrong", { authorization: `Bearer ${shop.secretKey}` }],
    ["GET", search, { authorization: `Bearer ${shop.secretKey}` }],
    ["GET", `${search}&key=${shop.secretKey}`, {}],
    ["POST", "/shopify/session", { authorization: `Bearer ${idToken}` }],
    ["POST", "/shopify/session", { authorization: "Bearer wrong" }],
    ["GET", "/shopify/import", { authorization: `Bearer ${idToken}` }],
    ["GET", "/shopify/theme", { authorization: `Bearer ${idToken}` }],
    ["DELETE", "/shopify/first-steps", { authorization: `Bearer ${idToken}` }],
  ] as const) {
    const { status, headers: answer } = await fetch(server.url + path, { method, headers });
    expect(answer.get("cache-control"), `${method} ${path} ${status}`).toBe("no-store");
  }
  for (const [path, headers] of [
    [search, { authorization: `Bearer ${shop.publicKey}` }],
    [`${search}&key=${shop.publicKey}`, {}],
  ] as const) {
    const { headers: answer } = await fetch(server.url + path, { headers });
    expect(answer.get("cache-control"), "an answer for a shopper").toBeNull();
  }
});
