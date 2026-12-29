// UMA-298: install the Shopify app and store access safely.
import { type ChildProcess, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { findPort } from "./primrow-server.ts";

// One server has two app registrations, such as the public app and the custom app of one merchant.
const publicApp = { id: "public-app-id", secret: "public-app-secret" };
const customApp = { id: "custom-app-id", secret: "custom-app-secret" };
type App = typeof publicApp;

let database: TestDatabase;
let shopify: Server;
let server: ChildProcess;
let serverUrl: string;
let log = "";
/** Each request for an access token that the false Shopify received. */
let exchanges: { shop: string; body: Record<string, string> }[] = [];
/** The server asks for an online token only to know who the user is. */
const isOnline = (body: Record<string, string>) =>
  body.requested_token_type?.endsWith(":online-access-token") ?? false;
const offlineExchanges = () => exchanges.filter(({ body }) => !isOnline(body));
/** Each token that the false Shopify gave. */
const tokens: string[] = [];
/** The tokens that operate, with their app and their shop. */
const alive = new Map<string, string>();
/** Shopify ends the tokens of an app before it sends the webhook. */
function endTokens(app: App, shop: string) {
  for (const [token, owner] of alive) if (owner === `${app.id} ${shop}`) alive.delete(token);
}

const listen = async (listener: Server) => {
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  return (listener.address() as AddressInfo).port;
};

/** Answers like Shopify. The answer to a GraphQL request does not depend on the query. */
function createShopify() {
  return createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const reply = (status: number, body: object) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

    if (request.url === "/admin/oauth/access_token") {
      const isJson = request.headers["content-type"]?.includes("json");
      const body = isJson ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text));
      exchanges.push({ shop: String(request.headers["x-test-shop"]), body });
      const app = [publicApp, customApp].find(({ id }) => id === body.client_id);
      if (app?.secret !== body.client_secret) return reply(401, { error: "invalid_client" });
      const [access_token, refresh_token] = ["shpat_", "shprt_"].map(
        (prefix) => prefix + randomBytes(16).toString("hex"),
      ) as [string, string];
      tokens.push(access_token, refresh_token);
      if (isOnline(body)) return reply(200, { access_token, associated_user: { id: 1 } });
      if (body.refresh_token && !alive.has(body.refresh_token)) {
        return reply(401, { error: "invalid_grant" });
      }
      const owner = `${body.client_id} ${request.headers["x-test-shop"]}`;
      for (const token of [access_token, refresh_token]) alive.set(token, owner);
      return reply(200, {
        access_token,
        refresh_token,
        scope: "read_products",
        expires_in: 3600,
        refresh_token_expires_in: 7_776_000,
      });
    }
    if (!alive.has(String(request.headers["x-shopify-access-token"]))) {
      return reply(401, { errors: "Invalid API key or access token" });
    }
    const shopLocales = [{ locale: "en", primary: true, published: true }];
    reply(200, { data: { shop: { id: "gid://shopify/Shop/1", name: "Example" }, shopLocales } });
  });
}

beforeAll(async () => {
  database = await startPostgres();
  shopify = createShopify();
  const shopifyPort = await listen(shopify);
  const port = await findPort();
  serverUrl = `http://127.0.0.1:${port}`;
  const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  server = spawn(
    process.execPath,
    ["--import", file("./shopify-fake.ts"), file("../../apps/server/src/main.ts")],
    {
      env: {
        PATH: process.env.PATH,
        PORT: String(port),
        DATABASE_URL: database.url,
        OPENSEARCH_URL: "http://127.0.0.1:1",
        SHOPIFY_APPS: [publicApp, customApp].map(({ id, secret }) => `${id}:${secret}`).join(","),
        ENCRYPTION_KEY: randomBytes(32).toString("base64"),
        FAKE_SHOPIFY_URL: `http://127.0.0.1:${shopifyPort}`,
      },
    },
  );
  for (const stream of [server.stdout, server.stderr]) {
    stream?.on("data", (chunk) => {
      log += chunk;
    });
  }
  for (let tries = 0; ; tries++) {
    if (
      await fetch(`${serverUrl}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (server.exitCode !== null || tries === 100) throw new Error(`The server failed: ${log}`);
    await sleep(100);
  }
}, 120_000);

afterAll(async () => {
  server?.kill();
  shopify?.close();
  await database?.stop();
});

beforeEach(() => {
  exchanges = [];
});

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** An ID token as Shopify makes it when a merchant opens the app. */
function idToken(app: App, shop: string, changes: object = {}, header = { alg: "HS256" }) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: `https://${shop}/admin`,
    dest: `https://${shop}`,
    aud: app.id,
    sub: "1",
    nbf: now - 5,
    iat: now - 5,
    exp: now + 60,
    ...changes,
  };
  const content = `${base64url({ typ: "JWT", ...header })}.${base64url(claims)}`;
  return `${content}.${createHmac("sha256", app.secret).update(content).digest("base64url")}`;
}

/** The admin page does this when a merchant opens the app. The first time installs it. */
const openApp = (token: string) =>
  fetch(`${serverUrl}/shopify/session`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });

/** Asks for the state of the theme, as the admin page does. */
const readTheme = (token: string) =>
  fetch(`${serverUrl}/shopify/theme`, { headers: { authorization: `Bearer ${token}` } });

async function sendWebhook(
  app: App,
  topic: string,
  shop: string,
  options: { secret?: string; triggeredAt?: Date; payload?: object } = {},
) {
  const { secret = app.secret, triggeredAt = new Date(), payload = {} } = options;
  const body = JSON.stringify({ shop_domain: shop, ...payload });
  const response = await fetch(`${serverUrl}/shopify/webhooks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-shopify-topic": topic,
      "x-shopify-shop-domain": shop,
      "x-shopify-webhook-id": randomBytes(8).toString("hex"),
      "x-shopify-triggered-at": triggeredAt.toISOString(),
      "x-shopify-hmac-sha256": createHmac("sha256", secret).update(body).digest("base64"),
    },
    body,
  });
  return response.status;
}

/** All data without the progress of the import, which changes in the background. */
const readInstallations = async () =>
  (await database.dump())
    .split("\n")
    .filter((line) => !line.startsWith("INSERT INTO public.shopify_import "))
    .join("\n");

const isStored = async (shop: string) => (await database.dump()).includes(shop);

it("installs each app registration with its own secret", async () => {
  for (const [app, shop] of [
    [publicApp, "one.myshopify.com"],
    [customApp, "two.myshopify.com"],
  ] as const) {
    const token = idToken(app, shop);
    expect((await openApp(token)).ok).toBe(true);
    expect(offlineExchanges().at(-1)).toMatchObject({
      shop,
      // Without "expiring", Shopify refuses the token of a new app.
      body: { client_id: app.id, client_secret: app.secret, subject_token: token, expiring: "1" },
    });
    expect(await isStored(shop)).toBe(true);
  }
});

it("keeps tokens and secrets out of the database, the log and the response", async () => {
  const response = await openApp(idToken(publicApp, "secret.myshopify.com"));
  expect(response.ok).toBe(true);
  expect(tokens.length).toBeGreaterThan(0);

  const places = {
    database: await database.dump(),
    log,
    response: (await response.text()) + JSON.stringify([...response.headers]),
  };
  for (const secret of [...tokens, publicApp.secret, customApp.secret]) {
    for (const [place, text] of Object.entries(places)) {
      expect(text.includes(secret), `a secret is in the ${place}`).toBe(false);
      const hex = Buffer.from(secret).toString("hex");
      expect(text.includes(hex), `a secret is in the ${place}, as bytes`).toBe(false);
    }
  }
});

it("refuses an ID token that Shopify did not make for this app", async () => {
  const shop = "attacker.myshopify.com";
  const past = Math.floor(Date.now() / 1000) - 600;
  const unsigned = `${idToken(publicApp, shop, {}, { alg: "none" }).split(".").slice(0, 2).join(".")}.`;
  const refused = {
    "no token": "",
    "not a token": "abc",
    "no signature": unsigned,
    "the secret of a different app": idToken({ ...publicApp, secret: customApp.secret }, shop),
    "an unknown app": idToken({ id: "unknown", secret: "unknown" }, shop),
    "an expired token": idToken(publicApp, shop, { exp: past }),
    "a store that is not on Shopify": idToken(publicApp, "attacker.example.com"),
    "a different issuer": idToken(publicApp, shop, { iss: "https://one.myshopify.com/admin" }),
  };
  for (const [name, token] of Object.entries(refused)) {
    expect((await openApp(token)).status, name).toBe(401);
    expect((await readTheme(token)).status, name).toBe(401);
  }
  // Shopify made this token, but the app is not on the shop.
  expect((await readTheme(idToken(publicApp, shop))).status).toBe(404);
  expect(exchanges, "a refused token went to Shopify").toEqual([]);
  expect(await isStored("attacker")).toBe(false);
});

it("refuses a webhook that Shopify did not sign, and changes nothing", async () => {
  const shop = "signed.myshopify.com";
  await openApp(idToken(publicApp, shop));
  const installed = await readInstallations();
  await sendWebhook(publicApp, "app/uninstalled", shop, { secret: customApp.secret });
  expect(await readInstallations(), "one app cannot uninstall a different app").toBe(installed);
  endTokens(publicApp, shop);
  await sendWebhook(publicApp, "app/uninstalled", shop);
  const before = await readInstallations();
  expect(before).not.toBe(installed);

  const { secret } = customApp;
  expect(await sendWebhook(publicApp, "shop/redact", shop, { secret: "wrong" })).toBe(401);
  // This is a correct webhook of the custom app, but that app is not on this shop.
  await sendWebhook(publicApp, "shop/redact", shop, { secret });
  expect(await readInstallations()).toBe(before);
});

it("answers each privacy webhook, and keeps personal data out of the log and the database", async () => {
  const shop = "privacy.myshopify.com";
  await openApp(idToken(publicApp, shop));
  const payload = { customer: { id: 1, email: "jane@example.test", phone: "555-0100" } };
  for (const topic of ["customers/data_request", "customers/redact"]) {
    expect(await sendWebhook(publicApp, topic, shop, { payload })).toBe(200);
  }
  expect(log + (await database.dump())).not.toMatch(/jane@example\.test|555-0100/);
});

it("needs new tokens after a new installation, and does not delete data at shop/redact", async () => {
  const [gone, returned] = ["gone.myshopify.com", "returned.myshopify.com"];
  for (const shop of [gone, returned]) {
    expect((await openApp(idToken(publicApp, shop))).ok).toBe(true);
    endTokens(publicApp, shop);
    // Shopify can send a webhook two times.
    expect(await sendWebhook(publicApp, "app/uninstalled", shop)).toBe(200);
    expect(await sendWebhook(publicApp, "app/uninstalled", shop)).toBe(200);
  }
  exchanges = [];
  expect((await openApp(idToken(publicApp, returned))).ok).toBe(true);
  expect(offlineExchanges(), "a new installation needs a new token").toHaveLength(1);

  // Shopify sends shop/redact 48 hours after the uninstall, also when the merchant came back. The
  // server deletes a store only 7 days after the uninstall: see shopify-removal.test.ts.
  for (const shop of [gone, returned]) {
    expect(await sendWebhook(publicApp, "shop/redact", shop)).toBe(200);
  }
  expect(await isStored(gone)).toBe(true);
  expect(await isStored(returned)).toBe(true);
});
