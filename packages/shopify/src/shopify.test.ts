import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createCatalog,
  createEvents,
  migrate,
  type StoreId,
  UnknownStoreError,
} from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createShopify,
  deleteRemovedStores,
  hasLeft,
  type Installation,
  InvalidIdTokenError,
  migrations,
  NoAccessError,
  ShopifyError,
  type ShopifyOptions,
  WrongSignatureError,
} from "./index.ts";
import { findShopsWithoutAccess } from "./removal.ts";

const publicApp = { clientId: "public-app", secret: "public-secret" };
const customApp = { clientId: "custom-app", secret: "custom-secret" };
type App = typeof publicApp;

const encryptionKey = randomBytes(32);
let database: TestDatabase;
const pools: Pool[] = [];
/** Each server process has its own connections. */
function startServer(options: Partial<ShopifyOptions> = {}) {
  const pool = new Pool({ connectionString: database.url });
  pools.push(pool);
  return createShopify({
    pool,
    webhookPool: pool,
    apps: [publicApp, customApp],
    encryptionKey,
    log: (line) => webhookLog.push(line),
    ...options,
  });
}
/** The lines that the webhooks of the present test made. */
let webhookLog: string[] = [];
let pool: Pool;
let server: ReturnType<typeof startServer>;
let otherServer: ReturnType<typeof startServer>;

/** An HTTP status, or no answer at all. */
type Failure = number | "no answer";

/** Keeps the rules of Shopify for tokens. */
class FakeShopify {
  expiresIn = 3600;
  secrets = [publicApp.secret, customApp.secret];
  /** The next requests get these failures, and the requests after them get a normal answer. */
  tokenFailures: Failure[] = [];
  graphqlFailures: Failure[] = [];
  tokenRequests: Record<string, string>[] = [];
  /** The requests for the name of a user. The other lists do not contain them. */
  userRequests = 0;
  user: object = { id: 1, first_name: "Olive", last_name: "Owner" };
  graphqlRequests = 0;
  /** The tokens that operate, with their app, their shop and their time. */
  #valid = new Map<string, { owner: string; givenAt: number }>();

  uninstall() {
    this.#valid.clear();
  }

  /** The time that the clock of Shopify is ahead of ours. */
  aheadMs = 0;

  passDays(days: number) {
    for (const token of this.#valid.values()) token.givenAt -= days * 86_400_000;
  }

  /** Shopify ends the tokens that this app got before the uninstall. */
  endTokens({ clientId }: App, shop: string, uninstalledAt: Date) {
    for (const [token, { owner, givenAt }] of this.#valid) {
      if (owner === `${clientId} ${shop}` && givenAt <= uninstalledAt.getTime()) {
        this.#valid.delete(token);
      }
    }
  }

  fetch = async (url: string, init: { body: string | URLSearchParams; headers: object }) => {
    const isTokenRequest = url.endsWith("/admin/oauth/access_token");
    if (isTokenRequest && String(init.body).includes("%3Aonline-access-token")) {
      this.userRequests++;
      return Response.json({ access_token: "online", associated_user: this.user });
    }
    const failure = (isTokenRequest ? this.tokenFailures : this.graphqlFailures).shift();
    const parameters: Record<string, string> = isTokenRequest
      ? Object.fromEntries(init.body as URLSearchParams)
      : {};
    if (isTokenRequest) this.tokenRequests.push(parameters);
    else this.graphqlRequests++;
    // Without this time, one server completes its work before the next one starts.
    await sleep(50);
    if (failure === "no answer") throw new TypeError("fetch failed");
    if (failure) return new Response("<html></html>", { status: failure });

    if (!isTokenRequest) {
      const token = new Headers(init.headers as HeadersInit).get("x-shopify-access-token") ?? "";
      if (!this.#valid.has(token)) return new Response("{}", { status: 401 });
      return Response.json({ data: { shopLocales: [{ locale: "de", primary: true }] } });
    }
    if (!this.secrets.includes(parameters.client_secret ?? "")) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    if (parameters.refresh_token && !this.#valid.has(parameters.refresh_token)) {
      return Response.json({ error: "invalid_grant" }, { status: 401 });
    }
    const [access, refresh] = [randomBytes(8).toString("hex"), randomBytes(8).toString("hex")];
    const owner = `${parameters.client_id} ${new URL(url).hostname}`;
    const givenAt = Date.now() + this.aheadMs;
    for (const token of [access, refresh]) this.#valid.set(token, { owner, givenAt });
    return Response.json({
      access_token: access,
      refresh_token: refresh,
      expires_in: this.expiresIn,
      refresh_token_expires_in: 7_776_000,
      scope: "read_products,read_locales",
    });
  };
}
let shopify: FakeShopify;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  pools.push(pool);
  await migrate(pool);
  await migrate(pool, migrations);
  server = startServer();
  otherServer = startServer();
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await Promise.all(pools.map((pool) => pool.end()));
  await database?.stop();
});

let shop: string;
beforeEach(() => {
  webhookLog = [];
  shopify = new FakeShopify();
  vi.stubGlobal("fetch", shopify.fetch);
  shop = `shop-${randomBytes(4).toString("hex")}.myshopify.com`;
});

function idToken(app: App, changes: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: `https://${shop}/admin`,
    dest: `https://${shop}`,
    aud: app.clientId,
    sub: "1",
    nbf: now,
    exp: now + 60,
    ...changes,
  };
  const content = [{ alg: "HS256" }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return `${content}.${createHmac("sha256", app.secret).update(content).digest("base64url")}`;
}

function sendWebhook(
  app: App,
  topic: string,
  triggeredAt = new Date(),
  payload: object = {},
  receiver = server,
) {
  if (topic === "app/uninstalled") shopify.endTokens(app, shop, triggeredAt);
  // The payload of these two has the domain of the shop, and Shopify signs it.
  const domain = {
    "app/uninstalled": { myshopify_domain: shop },
    "shop/redact": { shop_domain: shop },
  }[topic];
  const body = JSON.stringify({ ...domain, ...payload });
  const headers = new Headers({
    "x-shopify-topic": topic,
    "x-shopify-shop-domain": shop,
    "x-shopify-triggered-at": triggeredAt.toISOString(),
    "x-shopify-hmac-sha256": createHmac("sha256", app.secret).update(body).digest("base64"),
  });
  return receiver.receiveWebhook(headers, Buffer.from(body));
}

/** The IDs of the stores in the core that belong to the shop. */
async function storesOfShop() {
  const { rows } = await pool.query<{ id: StoreId }>(
    "select store.id from store join shopify_shop on store_id = store.id where domain = $1",
    [shop],
  );
  return rows.map(({ id }) => id);
}
const countStores = async () => (await pool.query("select from store")).rowCount;

/** Opens the app with an access token that needs a refresh in the next call. */
async function openWithOldToken(expiresIn = 60): Promise<Installation> {
  shopify.expiresIn = expiresIn;
  const installation = await server.openApp(idToken(publicApp));
  shopify.expiresIn = 3600;
  shopify.tokenRequests = [];
  return installation;
}

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000);

it("finds a person only while this app is installed", async () => {
  expect(await server.findPerson(idToken(publicApp))).toBeUndefined();
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  expect(storeId).toBeDefined();
  expect(await server.findPerson(idToken(publicApp))).toEqual({ id: expect.any(String), storeId });
  expect(await server.findPerson(idToken(publicApp, { sub: "2" })), "other user").toBeUndefined();
  expect(await server.findPerson(idToken(customApp)), "a different app").toBeUndefined();
  for (const token of [`${idToken(publicApp)}x`, idToken(publicApp, { exp: 0 })]) {
    await expect(server.findPerson(token)).rejects.toThrow(InvalidIdTokenError);
  }
  await sendWebhook(publicApp, "app/uninstalled", inHours(1));
  expect(await server.findPerson(idToken(publicApp))).toBeUndefined();
});

it("adds a user one time, also when the user opens two apps on two servers at the same time", async () => {
  await Promise.all([
    server.openApp(idToken(publicApp)),
    otherServer.openApp(idToken(publicApp)),
    server.openApp(idToken(customApp)),
  ]);
  const person = await server.findPerson(idToken(publicApp));
  expect(await server.findPerson(idToken(customApp))).toEqual(person);
  const [storeId] = await storesOfShop();
  const { rows } = await pool.query(
    "select person.id, name, email from person join store using (organization_id) where store.id = $1",
    [storeId],
  );
  expect(rows).toEqual([{ id: person?.id, name: "Olive Owner", email: null }]);

  const { userRequests } = shopify;
  await server.openApp(idToken(publicApp));
  expect(shopify.userRequests, "a known user needs no request").toBe(userRequests);
});

it("does not add a user when Shopify tells about a different one, or about none", async () => {
  for (const user of [{ id: 2, first_name: "Eda" }, {}, undefined]) {
    shopify.user = user as object;
    await expect(server.openApp(idToken(publicApp))).rejects.toThrow(ShopifyError);
    expect(await server.findPerson(idToken(publicApp))).toBeUndefined();
  }
  expect(() => server.verifyIdToken(idToken(publicApp, { sub: undefined }))).toThrow(
    InvalidIdTokenError,
  );
});

it("refreshes a token before it expires, one time for all servers", async () => {
  const installation = await openWithOldToken();
  const tokens = await Promise.all(
    [server, otherServer, server, otherServer].map((each) => each.accessToken(installation)),
  );
  expect(shopify.tokenRequests).toMatchObject([{ grant_type: "refresh_token" }]);
  expect(new Set(tokens).size).toBe(1);

  expect(await server.accessToken(installation)).toBe(tokens[0]);
  expect(shopify.tokenRequests, "the new token is valid for an hour").toHaveLength(1);
});

it("tries again with the same refresh token when Shopify has a problem", async () => {
  const installation = await openWithOldToken(0);
  shopify.tokenFailures = [503, "no answer", 429];
  await expect(server.accessToken(installation)).rejects.toThrow(ShopifyError);

  shopify.tokenFailures = [503, "no answer"];
  expect(await server.accessToken(installation)).toBeTruthy();
  const refreshTokens = shopify.tokenRequests.map(({ refresh_token }) => refresh_token);
  expect(refreshTokens).toHaveLength(6);
  expect(new Set(refreshTokens).size).toBe(1);
});

it("continues with a token that is still valid when a refresh is not possible", async () => {
  const installation = await openWithOldToken(60);
  shopify.tokenFailures = [500, 500, 500];
  expect(await server.accessToken(installation)).toBeTruthy();
});

it("stops when Shopify refuses the tokens, until the merchant opens the app again", async () => {
  const refusals = {
    "the refresh token": () => openWithOldToken(),
    "the access token": () => server.openApp(idToken(publicApp)),
  };
  for (const [name, open] of Object.entries(refusals)) {
    const installation = await open();
    shopify.uninstall();
    const query = () => server.graphql(installation, "{ shop { id } }");
    await expect(query(), name).rejects.toThrow(NoAccessError);

    shopify.tokenRequests = [];
    shopify.graphqlRequests = 0;
    await expect(query(), name).rejects.toThrow(NoAccessError);
    expect([shopify.tokenRequests.length, shopify.graphqlRequests], name).toEqual([0, 0]);

    await server.openApp(idToken(publicApp));
    await expect(query(), name).resolves.toBeTruthy();
  }
});

it("keeps the tokens when the settings have a wrong app secret", async () => {
  const installation = await openWithOldToken();
  const wrong = startServer({ apps: [{ ...publicApp, secret: "wrong" }] });
  await expect(wrong.accessToken(installation)).rejects.toThrow("invalid_request");
  shop = `new-${shop}`;
  await expect(wrong.openApp(idToken({ ...publicApp, secret: "wrong" }))).rejects.toThrow(
    ShopifyError,
  );
  expect(await server.accessToken(installation)).toBeTruthy();
});

it("does not decrypt tokens of a different installation or a different key", async () => {
  const victim = await server.openApp(idToken(publicApp));
  const other = await server.openApp(idToken(customApp));
  await pool.query(
    `update shopify_installation set tokens =
       (select tokens from shopify_installation where shop = $1 and client_id = $2)
     where shop = $1 and client_id = $3`,
    [shop, victim.clientId, other.clientId],
  );
  await expect(server.accessToken(other)).rejects.toThrow("ENCRYPTION_KEY");
  await expect(startServer({ encryptionKey: randomBytes(32) }).accessToken(victim)).rejects.toThrow(
    "ENCRYPTION_KEY",
  );

  // The next opening of the app repairs it.
  await server.openApp(idToken(customApp));
  expect(await server.accessToken(other)).not.toBe(await server.accessToken(victim));
});

it("makes one store when a merchant opens two apps for the first time at the same time", async () => {
  const before = (await countStores()) ?? 0;
  await Promise.all(
    [server, otherServer].flatMap((each) => [
      each.openApp(idToken(publicApp)),
      each.openApp(idToken(customApp)),
    ]),
  );
  expect(shopify.tokenRequests.map(({ client_id }) => client_id).sort()).toEqual([
    customApp.clientId,
    publicApp.clientId,
  ]);
  expect(await storesOfShop()).toHaveLength(1);
  expect(await countStores()).toBe(before + 1);
});

it("keeps nothing of a first opening that fails in the middle", async () => {
  const before = await countStores();
  shopify.graphqlFailures = [500];
  await expect(server.openApp(idToken(publicApp))).rejects.toThrow(ShopifyError);
  expect(await countStores()).toBe(before);

  const installation = await server.openApp(idToken(publicApp));
  expect(await storesOfShop()).toHaveLength(1);
  expect(await server.accessToken(installation)).toBeTruthy();
});

it("asks for a new ID token when Shopify refuses it, and permits a small clock difference", async () => {
  shopify.tokenFailures = [400];
  await expect(server.openApp(idToken(publicApp))).rejects.toThrow(InvalidIdTokenError);
  expect(shopify.tokenRequests, "a new try with the same ID token cannot help").toHaveLength(1);

  const now = Math.floor(Date.now() / 1000);
  const verify = (changes: object) => () => server.verifyIdToken(idToken(publicApp, changes));
  expect(verify({ exp: now - 3 })).not.toThrow();
  expect(verify({ nbf: now + 3 })).not.toThrow();
  expect(verify({ nbf: now + 60 })).toThrow(InvalidIdTokenError);
  expect(verify({ exp: now - 60 })).toThrow(InvalidIdTokenError);
});

it("ignores a webhook from before the present installation", async () => {
  const beforeInstallation = new Date(Date.now() - 1000);
  const installation = await server.openApp(idToken(publicApp));
  const scopes = async () =>
    (await pool.query("select scopes from shopify_installation where shop = $1", [shop])).rows[0]
      .scopes;

  await sendWebhook(publicApp, "app/uninstalled", beforeInstallation);
  await sendWebhook(publicApp, "app/scopes_update", beforeInstallation, { current: ["old"] });
  expect(await server.accessToken(installation)).toBeTruthy();
  expect(await scopes()).toEqual(["read_products", "read_locales"]);

  await sendWebhook(publicApp, "app/scopes_update", new Date(), { current: ["read_products"] });
  expect(await scopes()).toEqual(["read_products"]);
  await sendWebhook(publicApp, "app/uninstalled", new Date());
  await expect(server.accessToken(installation)).rejects.toThrow(NoAccessError);
});

it("does not ignore an uninstall because of a refresh at almost the same time", async () => {
  const installation = await openWithOldToken();
  const uninstalledAt = new Date();
  await server.accessToken(installation);
  shopify.uninstall();
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  await expect(server.accessToken(installation)).rejects.toThrow(NoAccessError);
});

it("does not lose an uninstall when Shopify gives no answer about the app", async () => {
  const installation = await server.openApp(idToken(publicApp));
  shopify.graphqlFailures = ["no answer"];
  await expect(sendWebhook(publicApp, "app/uninstalled")).rejects.toThrow(ShopifyError);
  // Shopify sends the webhook again after an error.
  await sendWebhook(publicApp, "app/uninstalled");
  await expect(server.accessToken(installation)).rejects.toThrow(NoAccessError);
  expect(webhookLog).toHaveLength(1);
});

it("keeps a merchant who came back in the 2 minutes before a late message, also when the shop is closed", async () => {
  const installation = await server.openApp(idToken(publicApp));
  for (const status of [402, 403, 404, 423]) {
    shopify.graphqlFailures = [status];
    // Shopify ended the older tokens. The ones of this opening are newer than the uninstall.
    const message = sendWebhook(publicApp, "app/uninstalled", new Date(Date.now() - 60_000));
    await expect(message, `${status}`).rejects.toThrow(ShopifyError);
  }
  await expect(server.accessToken(installation)).resolves.toBeTruthy();
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);
});

it("ends the access after an uninstall when Shopify tells that the shop is closed", async () => {
  for (const status of [402, 403, 404, 423]) {
    const installation = await server.openApp(idToken(publicApp));
    shopify.graphqlFailures = [status];
    shopify.graphqlRequests = 0;
    await sendWebhook(publicApp, "app/uninstalled");
    // A second question would get a different answer, because the tokens ended too.
    expect(shopify.graphqlRequests, `${status}`).toBe(1);
    await expect(server.accessToken(installation), `${status}`).rejects.toThrow(NoAccessError);
    await deleteAfter(7.1);
    expect(await storesOfShop(), `${status}`).toEqual([]);
  }
});

it("does not lose an uninstall after the clock of the server went back", async () => {
  await server.openApp(idToken(publicApp));
  await pool.query(
    `update shopify_installation set
       confirmed_at = confirmed_at + interval '1 minute',
       opened_at = opened_at + interval '1 minute',
       scopes_at = scopes_at + interval '1 minute'
     where shop = $1`,
    [shop],
  );
  await sendWebhook(publicApp, "app/uninstalled");
  await deleteAfter(7.1);
  expect(await storesOfShop()).toEqual([]);
});

it("does not let the time of a webhook refuse the later openings", async () => {
  await server.openApp(idToken(publicApp));
  await sendWebhook(publicApp, "app/uninstalled", inHours(365 * 24));
  await passDays(1);
  shopify.tokenFailures = [500, 500, 500, 500];
  await expect(server.openApp(idToken(publicApp))).rejects.toThrow(ShopifyError);
  await deleteAfter(30);
  expect(await storesOfShop(), "the merchant came back").toHaveLength(1);
});

it("asks Shopify when shop/redact comes for a store that looks installed", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  if (!storeId) throw new Error("The shop has no store");
  const catalog = createCatalog(pool).forStore(storeId);
  await catalog.saveMarkets([{ id: "eu", currency: "EUR" }]);

  await sendWebhook(publicApp, "shop/redact");
  await deleteAfter(7);
  expect(await storesOfShop(), "the app is installed").toHaveLength(1);

  // Shopify did not deliver app/uninstalled.
  shopify.uninstall();
  shopify.graphqlFailures = ["no answer"];
  const redactedAt = inHours(55);
  await expect(sendWebhook(publicApp, "shop/redact", redactedAt)).rejects.toThrow(ShopifyError);
  await deleteAfter(7);
  expect(await storesOfShop(), "Shopify did not answer").toHaveLength(1);

  await sendWebhook(publicApp, "shop/redact", redactedAt);
  await deleteAfter(6.9);
  expect(await storesOfShop()).toHaveLength(1);
  await deleteAfter(0.1);
  expect(await storesOfShop()).toEqual([]);
  expect((await pool.query("select from market where store_id = $1", [storeId])).rowCount).toBe(0);
  await sendWebhook(publicApp, "shop/redact");
});

it("deletes the data of a closed store after shop/redact, but not of a merchant who came back", async () => {
  await server.openApp(idToken(publicApp));
  for (const status of [402, 403, 404, 423]) {
    shopify.graphqlFailures = [status];
    // The merchant came back 6 minutes after the uninstall.
    await sendWebhook(publicApp, "shop/redact", inHours(47.9));
  }
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);

  shopify.graphqlFailures = [402];
  await sendWebhook(publicApp, "shop/redact", inHours(55));
  await deleteAfter(7);
  expect(await storesOfShop()).toEqual([]);
});

it("can delete the data after a change of the encryption key", async () => {
  await server.openApp(idToken(publicApp));
  const changed = startServer({ encryptionKey: randomBytes(32) });
  await sendWebhook(publicApp, "shop/redact", inHours(24), {}, changed);
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);
  await sendWebhook(publicApp, "shop/redact", inHours(55), {}, changed);
  await deleteAfter(7);
  expect(await storesOfShop()).toEqual([]);
});

it("gets new tokens when a merchant comes back before the webhook of the uninstall", async () => {
  await server.openApp(idToken(publicApp, { nbf: Math.floor(Date.now() / 1000) - 5 }));
  shopify.uninstall();
  const uninstalledAt = new Date();
  // The claims of an ID token have no milliseconds.
  await sleep(1000);
  const installation = await server.openApp(idToken(publicApp));
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  await expect(server.graphql(installation, "{ shop { id } }")).resolves.toBeTruthy();
  await sendWebhook(publicApp, "shop/redact");
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);
});

it("keeps the store of a merchant who comes back while Shopify has a problem", {
  timeout: 20_000, // The tries again and the pauses need almost 5 seconds.
}, async () => {
  const installation = await server.openApp(idToken(publicApp));
  shopify.uninstall();
  const uninstalledAt = new Date();
  await sleep(1000);
  shopify.tokenFailures = [500, 500, 500];
  await expect(server.openApp(idToken(publicApp))).resolves.toEqual(installation);

  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  const redactedAt = new Date(uninstalledAt.getTime() + 48 * 3_600_000);
  await sendWebhook(publicApp, "shop/redact", redactedAt);
  await deleteRemoved();
  expect(await storesOfShop()).toHaveLength(1);

  // Now there are no tokens that the merchant can continue with.
  await sendWebhook(publicApp, "app/uninstalled");
  await sleep(1000);
  shopify.tokenFailures = [500, 500, 500];
  await expect(server.openApp(idToken(publicApp))).rejects.toThrow(ShopifyError);
  await sendWebhook(publicApp, "shop/redact");
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);
});

it("keeps the store of a merchant who comes back and then loses the tokens", async () => {
  await server.openApp(idToken(publicApp));
  await sendWebhook(publicApp, "app/uninstalled");
  await sleep(1000);
  const installation = await server.openApp(idToken(publicApp));
  shopify.uninstall();
  await expect(server.accessToken(installation)).resolves.toBeTruthy();
  await expect(server.graphql(installation, "{ shop { id } }")).rejects.toThrow(NoAccessError);
  await sendWebhook(publicApp, "shop/redact", inHours(48));
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);
});

it("deletes the store after the last shop/redact of two apps without an uninstall webhook", async () => {
  await server.openApp(idToken(publicApp));
  await server.openApp(idToken(customApp));
  shopify.uninstall();
  await sendWebhook(customApp, "shop/redact", inHours(55));
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);
  await sendWebhook(publicApp, "shop/redact", inHours(55));
  await deleteAfter(7);
  expect(await storesOfShop()).toEqual([]);
});

it("does not let the secret of one app act on the shop of a different app", async () => {
  const installation = await server.openApp(idToken(publicApp));
  await pool.query(
    `insert into shopify_collection_order (shop, collection_id, failure, attempts, due_at)
     values ($1, '1', 'no_permission', 5, now() + interval '1 hour')`,
    [shop],
  );
  const attempts = async () =>
    (await pool.query("select attempts from shopify_collection_order where shop = $1", [shop]))
      .rows[0].attempts;
  const attack = async () => {
    await sendWebhook(customApp, "app/scopes_update", new Date(), { current: [] });
    await server.closeSteps(idToken(customApp));
    return {
      attempts: await attempts(),
      needsSteps: await server.needsSteps(idToken(customApp)),
      import: await server.readImport({ clientId: customApp.clientId, shop }),
    };
  };
  const nothing = { attempts: 5, needsSteps: false, import: undefined };
  expect(await attack(), "an app that was never on the shop").toEqual(nothing);

  await server.openApp(idToken(customApp));
  await sendWebhook(customApp, "app/uninstalled");
  expect(await attack(), "an app that is not on the shop now").toEqual(nothing);

  // The app of the shop can do all of it.
  expect(await server.needsSteps(idToken(publicApp))).toBe(true);
  expect(await server.readImport(installation)).toBeDefined();
  await sendWebhook(publicApp, "app/scopes_update", new Date(), { current: [] });
  expect(await attempts()).toBe(0);
  await server.closeSteps(idToken(publicApp));
  expect(await server.needsSteps(idToken(publicApp))).toBe(false);
});

it("does not take a change of the scopes as proof of new tokens", async () => {
  await server.openApp(idToken(publicApp, { nbf: Math.floor(Date.now() / 1000) - 5 }));
  shopify.uninstall();
  await sleep(1000);
  const token = idToken(publicApp);
  await sendWebhook(publicApp, "app/scopes_update", new Date(), { current: ["read_products"] });
  const installation = await server.openApp(token);
  await expect(server.graphql(installation, "{ shop { id } }")).resolves.toBeTruthy();
});

it("refreshes an access token that Shopify refuses before it expires", async () => {
  const installation = await server.openApp(idToken(publicApp));
  shopify.graphqlFailures = [401];
  await expect(server.graphql(installation, "{ shop { id } }")).resolves.toBeTruthy();

  shopify.graphqlFailures = [401];
  // An answer without the documented reason, for example from a proxy.
  shopify.tokenFailures = [401];
  await expect(server.graphql(installation, "{ shop { id } }")).rejects.toThrow(ShopifyError);
  await expect(server.graphql(installation, "{ shop { id } }")).resolves.toBeTruthy();
});

it("continues to operate for other shops when one shop is slow", async () => {
  const small = new Pool({ connectionString: database.url, max: 2 });
  pools.push(small);
  const busy = startServer({ pool: small });
  const other = await busy.openApp(idToken(publicApp));
  shop = `slow-${shop}`;
  let answer = () => {};
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  vi.stubGlobal("fetch", async (...request: Parameters<typeof shopify.fetch>) => {
    await slow;
    return shopify.fetch(...request);
  });
  const openings = Array.from({ length: 5 }, () => busy.openApp(idToken(publicApp)));
  await sleep(100);
  expect(await busy.accessToken(other)).toBeTruthy();
  answer();
  await Promise.all(openings);
});

it("accepts the webhook of a product while all other connections wait for Shopify", async () => {
  await server.openApp(idToken(publicApp));
  const small = new Pool({ connectionString: database.url, max: 1, connectionTimeoutMillis: 1000 });
  pools.push(small);
  const busy = startServer({ pool: small });
  const connection = await small.connect();
  await sendWebhook(publicApp, "products/update", new Date(), { id: 7 }, busy).finally(() =>
    connection.release(),
  );
  const { rows } = await pool.query("select item_id from shopify_change where shop = $1", [shop]);
  expect(rows).toEqual([{ item_id: "gid://shopify/Product/7" }]);
});

it("uses the signed domain of an uninstall, and not the header", async () => {
  const installation = await server.openApp(idToken(publicApp));
  const payload = { id: 7, myshopify_domain: "other.myshopify.com" };
  const result = await sendWebhook(publicApp, "app/uninstalled", new Date(), payload);
  expect(result).toEqual({ topic: "app/uninstalled", shopId: "7" });
  expect(await server.accessToken(installation)).toBeTruthy();
});

it("accepts the old and the new secret of an app while the secret changes", async () => {
  const newApp = { ...publicApp, secret: "new-secret" };
  // Shopify accepts only the new secret in a request.
  shopify.secrets = [newApp.secret];
  const changing = startServer({ apps: [newApp, publicApp] });
  const installation = await changing.openApp(idToken(publicApp));
  expect(changing.verifyIdToken(idToken(newApp))).toEqual(installation);

  for (const app of [publicApp, newApp]) {
    await expect(sendWebhook(app, "shop/redact", new Date(), {}, changing)).resolves.toBeTruthy();
  }
  await expect(sendWebhook(customApp, "shop/redact", new Date(), {}, changing)).rejects.toThrow(
    "signature",
  );
});

it("keeps the store until the last app registration is gone", async () => {
  await server.openApp(idToken(publicApp));
  await sendWebhook(customApp, "app/uninstalled");
  await sendWebhook(customApp, "shop/redact", inHours(55));
  await deleteAfter(7);
  expect(await storesOfShop(), "the custom app was never on this shop").toHaveLength(1);

  await server.openApp(idToken(customApp));
  await sendWebhook(publicApp, "app/uninstalled");
  await sendWebhook(publicApp, "shop/redact");
  await deleteAfter(7);
  expect(await storesOfShop(), "the custom app is installed").toHaveLength(1);

  await sendWebhook(customApp, "app/uninstalled");
  await deleteAfter(7);
  expect(await storesOfShop()).toEqual([]);
});

/** Makes each saved time of the shop older, as if these days passed. */
const passDays = (days: number) => {
  shopify.passDays(days);
  return pool.query(
    `update shopify_installation set
       confirmed_at = confirmed_at - $2 * interval '1 day',
       opened_at = opened_at - $2 * interval '1 day',
       removed_at = removed_at - $2 * interval '1 day',
       uninstalled_at = uninstalled_at - $2 * interval '1 day',
       scopes_at = scopes_at - $2 * interval '1 day'
     where shop = $1`,
    [shop, days],
  );
};

/** Gives the log. The other shops of this file have no removal that is 7 days old. */
async function deleteRemoved(database = pool, signal = new AbortController().signal) {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  await deleteRemovedStores(database, { signal, log });
  expect(lines.join()).not.toContain("myshopify.com");
  return lines.join("\n");
}

async function deleteAfter(days: number) {
  await passDays(days);
  return deleteRemoved();
}

const waitForLock = (count = 1) =>
  vi.waitFor(async () => {
    const waiting = "select from pg_stat_activity where wait_event_type = 'Lock'";
    expect((await pool.query(waiting)).rowCount).toBe(count);
  });

/** Shopify gets the next requests, but gives no answer before `answer`. */
function holdShopify() {
  let answer = () => {};
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = new Promise<void>((resolve) => {
    vi.stubGlobal("fetch", async (...request: Parameters<typeof shopify.fetch>) => {
      resolve();
      await slow;
      return shopify.fetch(...request);
    });
  });
  return { asked, answer };
}

it("deletes a removed store only when each app of the shop is removed for 7 days", async () => {
  await server.openApp(idToken(publicApp));
  await server.openApp(idToken(customApp));
  await sendWebhook(publicApp, "app/uninstalled");
  await deleteAfter(30);
  expect(await storesOfShop(), "the custom app is installed").toHaveLength(1);

  await sendWebhook(customApp, "app/uninstalled");
  await deleteAfter(6.9);
  expect(await storesOfShop(), "6.9 days after the last uninstall").toHaveLength(1);

  await passDays(0.1);
  // An old version of the server does not save the time.
  const setTime =
    "update shopify_installation set removed_at = $3 where shop = $1 and client_id = $2";
  await pool.query(setTime, [shop, publicApp.clientId, null]);
  await deleteRemoved();
  expect(await storesOfShop(), "a time is not known").toHaveLength(1);

  await pool.query(setTime, [shop, publicApp.clientId, inHours(-30 * 24)]);
  const [storeId] = await storesOfShop();
  expect(await deleteRemoved()).toContain(`Store ${storeId} is deleted`);
  expect(await storesOfShop()).toEqual([]);
});

it("keeps a store that lost its access without a message about an uninstall", async () => {
  const installation = await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  const changed = startServer({ encryptionKey: randomBytes(32) });
  await expect(changed.graphql(installation, "{ shop { id } }")).rejects.toThrow("decrypt");
  await passDays(60);
  expect(await deleteRemoved(), "the tokens do not decrypt").not.toContain(storeId);

  shopify.uninstall();
  await expect(server.graphql(installation, "{ shop { id } }")).rejects.toThrow(NoAccessError);
  await passDays(60);
  expect(await deleteRemoved()).toContain(`Store ${storeId} has no access to Shopify`);
  expect(await storesOfShop()).toEqual([storeId]);

  // A removed app does not change this for the app that only lost its access.
  await server.openApp(idToken(customApp));
  await sendWebhook(customApp, "app/uninstalled");
  await passDays(60);
  expect(await deleteRemoved()).toContain(`Store ${storeId} has no access to Shopify`);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("keeps a store after an uninstall webhook that is late or comes again", async () => {
  await server.openApp(idToken(publicApp));
  await passDays(20);
  const uninstalledAt = inHours(-10 * 24);
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  await deleteRemoved();
  expect(await storesOfShop(), "the 7 days start when the message comes").toHaveLength(1);

  await passDays(6);
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  await server.openApp(idToken(publicApp));
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  await deleteAfter(30);
  expect(await storesOfShop(), "the merchant came back before the last message").toHaveLength(1);

  // The second uninstall has its own time, and its second message does not move this time.
  await sendWebhook(publicApp, "app/uninstalled");
  await deleteAfter(6);
  expect(await storesOfShop()).toHaveLength(1);
  await sendWebhook(publicApp, "app/uninstalled");
  await deleteAfter(1);
  expect(await storesOfShop()).toEqual([]);
});

it.each([
  { failure: 403, reason: "our settings" },
  { failure: 400, reason: "the ID token" },
])(
  "keeps the store of a merchant who comes back while Shopify refuses $reason",
  async ({ failure }) => {
    await server.openApp(idToken(publicApp));
    await sendWebhook(publicApp, "app/uninstalled");
    await passDays(6);
    shopify.tokenFailures = [failure];
    await expect(server.openApp(idToken(publicApp))).rejects.toThrow();
    await deleteAfter(30);
    expect(await storesOfShop()).toHaveLength(1);
  },
);

it("keeps the store of a merchant who comes back while the deletion waits", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  await passDays(7);

  // PostgreSQL gives the lock to the opening first, and then to the deletion.
  const blocker = await pool.connect();
  await blocker.query("begin");
  await blocker.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [shop]);
  shopify.tokenFailures = [403];
  const opening = server.openApp(idToken(publicApp)).catch((error) => error);
  await waitForLock();
  const deletion = deleteRemoved();
  await waitForLock(2);
  await blocker.query("rollback");
  blocker.release();
  expect(await opening).toBeInstanceOf(ShopifyError);
  expect(await deletion).not.toContain(storeId);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("deletes the removed stores while events arrive, also when one of them stays locked", async () => {
  const events = createEvents(pool, 200_000);
  const save = (id: StoreId) =>
    events.save(id, { session: randomUUID(), market: "uk" }, [
      { id: randomUUID(), type: "cart", product: "1", quantity: 1 },
    ]);
  const ids: StoreId[] = [];
  // The deletion starts with the store that waits for the longest time.
  for (const days of [9, 8]) {
    shop = `events-${days}-${shop}`;
    await server.openApp(idToken(publicApp));
    const [id] = await storesOfShop();
    if (!id) throw new Error("The shop has no store");
    await save(id);
    ids.push(id);
    await sendWebhook(publicApp, "app/uninstalled");
    await passDays(days);
  }
  const [first, second] = ids as [StoreId, StoreId];
  const deleteWhileLocked = async (work: () => Promise<unknown>) => {
    const blocker = await pool.connect();
    await blocker.query("begin");
    await blocker.query("select from event where store_id = $1 for update", [first]);
    const deletion = deleteRemoved();
    await waitForLock();
    await work();
    await blocker.query("rollback");
    blocker.release();
    return deletion;
  };

  const log = await deleteWhileLocked(() => sleep(6000));
  expect(log).toContain(`Store ${first} is busy`);
  expect(log).toContain(`Store ${second} is deleted`);

  let saved: Promise<unknown> | undefined;
  const next = await deleteWhileLocked(async () => {
    saved = save(first).catch((error) => error);
    await waitForLock(2);
  });
  expect(next).toContain(`Store ${first} is deleted`);
  expect(await saved).toBeInstanceOf(UnknownStoreError);
});

it("deletes all or nothing when the deletion stops in the middle, and continues later", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  if (!storeId) throw new Error("The shop has no store");
  await createCatalog(pool)
    .forStore(storeId)
    .saveMarkets([{ id: "eu", currency: "EUR" }]);
  await sendWebhook(publicApp, "app/uninstalled");
  await passDays(7);

  const blocker = await pool.connect();
  try {
    await blocker.query("begin");
    await blocker.query("select from market where store_id = $1 for update", [storeId]);
    const deletion = deleteRemoved();
    await waitForLock();
    await pool.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where wait_event_type = 'Lock'",
    );
    expect(await deletion).toContain(`Store ${storeId} is not deleted`);
  } finally {
    await blocker.query("rollback");
    blocker.release();
  }
  const count = async (table: string) =>
    (await pool.query(`select from ${table} where store_id = $1`, [storeId])).rowCount;
  expect([await count("market"), await count("shopify_shop")]).toEqual([1, 1]);
  await deleteRemoved();
  expect([await count("market"), await count("shopify_shop")]).toEqual([0, 0]);
});

it("deletes the store when one app sent only shop/redact, and the other only the uninstall", async () => {
  await server.openApp(idToken(publicApp));
  await server.openApp(idToken(customApp));
  shopify.uninstall();
  await sendWebhook(publicApp, "shop/redact", inHours(55));
  await sendWebhook(customApp, "app/uninstalled");
  await deleteRemoved();
  expect(await storesOfShop()).toHaveLength(1);
  await deleteAfter(7);
  expect(await storesOfShop()).toEqual([]);
});

it.each([
  { version: "in time", hours: 48 },
  { version: "4 hours late", hours: 52 },
  { version: "almost 6 hours late", hours: 53.9 },
])(
  "keeps the store of a merchant who came back at once when shop/redact is $version",
  async ({ hours }) => {
    await server.openApp(idToken(publicApp));
    const [storeId] = await storesOfShop();
    await passDays(1);
    shopify.uninstall();
    await sendWebhook(publicApp, "app/uninstalled");
    // Shopify refuses the opening, so only its saved time tells that the merchant came back.
    shopify.tokenFailures = [403];
    await expect(server.openApp(idToken(publicApp))).rejects.toThrow(ShopifyError);
    await sendWebhook(publicApp, "shop/redact", inHours(hours));
    expect(await deleteAfter(30)).toContain(`Store ${storeId} has no access to Shopify`);
    expect(await storesOfShop()).toEqual([storeId]);
  },
);

it.each([
  { version: "in time", hours: 48 },
  { version: "4 hours late", hours: 52 },
])(
  "deletes the store of a merchant who left when only shop/redact comes, $version",
  async ({ hours }) => {
    await server.openApp(idToken(publicApp));
    await passDays(1);
    shopify.uninstall();
    await sendWebhook(publicApp, "shop/redact", inHours(hours));
    await deleteAfter(6.9);
    expect(await storesOfShop()).toHaveLength(1);
    await deleteAfter(0.1);
    expect(await storesOfShop()).toEqual([]);
  },
);

it("keeps a store that an older version of the server saved without the time of the removal", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  // The older version does not know if Shopify refused an opening of the merchant after that.
  await pool.query("update shopify_installation set removed_at = null where shop = $1", [shop]);
  await sendWebhook(publicApp, "shop/redact", inHours(55));
  expect(await deleteAfter(30)).toContain(`Store ${storeId} has no access to Shopify`);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("keeps a store that loses its access after shop/redact came for the installed app", async () => {
  const installation = await server.openApp(idToken(publicApp));
  await sendWebhook(publicApp, "shop/redact", inHours(55));
  shopify.uninstall();
  await expect(server.graphql(installation, "{ shop { id } }")).rejects.toThrow(NoAccessError);
  await deleteAfter(8);
  expect(await storesOfShop()).toHaveLength(1);
});

it.each([
  { copy: "without the app", hasLeft: true },
  { copy: "with the app", hasLeft: false },
])("keeps the store of an old copy $copy when an old webhook comes", async ({ hasLeft }) => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  if (hasLeft) await sendWebhook(publicApp, "app/uninstalled");
  await passDays(9);
  // scripts/server.sh does this, because the merchant possibly came back after the copy.
  await pool.query("update shopify_installation set opened_at = now() where shop = $1", [shop]);
  shopify.uninstall();
  await sendWebhook(publicApp, "app/uninstalled", inHours(-1));
  await sendWebhook(publicApp, "shop/redact", inHours(47));
  expect(await deleteAfter(7)).toContain(`Store ${storeId} has no access to Shopify`);
  expect(await storesOfShop()).toEqual([storeId]);

  await sendWebhook(publicApp, "app/uninstalled");
  await deleteAfter(7);
  expect(await storesOfShop()).toEqual([]);
});

/** Runs a command that the guide gives to the operator, and gives the number of the changed rows. */
async function runFromGuide(name: RegExp, values: Record<string, string>) {
  const guide = readFileSync(new URL("../../../docs/self-hosting.md", import.meta.url), "utf8");
  const commands = [...guide.matchAll(/psql -U primrow -c "(update [^"]*)"/g)].map(
    ([, command = ""]) => command,
  );
  const [command = "", ...others] = commands.filter((each) => name.test(each));
  expect([command === "", others.length], "the guide has it one time").toEqual([false, 0]);
  const sql = Object.entries(values).reduce((text, [key, value]) => {
    expect(text).toContain(key);
    return text.replaceAll(key, value);
  }, command);
  return (await pool.query(sql)).rowCount;
}
const deleteAsInGuide = (storeId = "") =>
  runFromGuide(/removed_at = now\(\)(?!.*DOMAIN)/, { "ID-OF-THE-STORE": storeId });
const deleteClosedShop = (storeId = "", domain = shop) =>
  runFromGuide(/removed_at = now\(\).*DOMAIN/, {
    "ID-OF-THE-STORE": storeId,
    "DOMAIN-OF-THE-SHOP": domain,
  });
const setTokenEnd = (app: App, days: number) =>
  pool.query(
    `update shopify_installation set access_expires_at = now() - $3 * interval '1 day'
     where shop = $1 and client_id = $2`,
    [shop, app.clientId, days],
  );

it.each([402, 403, 404, 423])(
  "lets the operator delete a closed store that keeps its tokens because Shopify answers %i",
  async (status) => {
    await server.openApp(idToken(publicApp));
    const [storeId] = await storesOfShop();
    // The merchant left 3 hours after the opening, so the server does not know that they left.
    shopify.graphqlFailures = [status];
    await sendWebhook(publicApp, "shop/redact", inHours(51));
    expect(await deleteAsInGuide(storeId), "its token was good some time ago").toBe(0);
    await setTokenEnd(publicApp, 1.9);
    expect(await deleteAsInGuide(storeId)).toBe(0);
    await setTokenEnd(publicApp, 2.1);
    expect(await deleteAsInGuide(storeId)).toBe(1);
    await deleteAfter(6.9);
    expect(await storesOfShop()).toEqual([storeId]);
    await deleteAfter(0.1);
    expect(await storesOfShop()).toEqual([]);
  },
);

it("lets the operator delete a closed shop that still gets access, only with its ID and its domain", async () => {
  const installation = await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  expect(await deleteAsInGuide(storeId)).toBe(0);

  expect(await deleteClosedShop(storeId, "other.myshopify.com"), "a wrong domain").toBe(0);
  expect(await deleteClosedShop(randomUUID()), "a wrong ID").toBe(0);
  await deleteAfter(30);
  expect(await storesOfShop()).toEqual([storeId]);
  expect(await server.accessToken(installation)).toBeTruthy();

  expect(await deleteClosedShop(storeId)).toBe(1);
  await expect(server.accessToken(installation)).rejects.toThrow(NoAccessError);
  await deleteAfter(6.9);
  expect(await storesOfShop()).toEqual([storeId]);
  await deleteAfter(0.1);
  expect(await storesOfShop()).toEqual([]);
});

it("does not let the operator delete a store when one of its two apps has access", async () => {
  await server.openApp(idToken(publicApp));
  await server.openApp(idToken(customApp));
  const [storeId] = await storesOfShop();
  await setTokenEnd(publicApp, 30);
  expect(await deleteAsInGuide(storeId)).toBe(0);
  await setTokenEnd(customApp, 1.9);
  expect(await deleteAsInGuide(storeId), "the second app had access 1.9 days ago").toBe(0);
  await sendWebhook(publicApp, "app/uninstalled");
  expect(await deleteAsInGuide(storeId)).toBe(0);
  await setTokenEnd(customApp, 30);
  expect(await deleteAsInGuide(storeId)).toBe(2);
  // The operator was wrong: the merchant opens the app.
  await expect(server.openApp(idToken(customApp))).resolves.toBeTruthy();
  await deleteAfter(30);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("does not let the operator delete a store that gets new access at the same time", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await setTokenEnd(publicApp, 30);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      "update shopify_installation set access_expires_at = now() + interval '1 hour' where shop = $1",
      [shop],
    );
    const changed = deleteAsInGuide(storeId);
    await vi.waitFor(async () => {
      const { rowCount } = await pool.query(
        `select from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock' and query like '%removed_at = now%'`,
      );
      expect(rowCount).toBeGreaterThan(0);
    });
    await client.query("commit");
    expect(await changed).toBe(0);
  } finally {
    client.release(true);
  }
  await deleteAfter(30);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("does not use the time of a removal from before the last tokens", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  // An older version of the server does not know `removed_at`, and saved a return and an uninstall.
  await pool.query(
    `update shopify_installation set tokens = null, access_expires_at = null, opened_at = null,
       removed_at = confirmed_at - interval '8 days'
     where shop = $1`,
    [shop],
  );
  expect(await deleteAfter(30)).toContain(`Store ${storeId} has no access to Shopify`);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("marks a change only for an app with access, and imports all when the merchant comes back", async () => {
  const change = (app: App, id: number) => sendWebhook(app, "products/update", new Date(), { id });
  const countChanges = async () =>
    (await pool.query("select from shopify_change where shop = $1", [shop])).rowCount;
  const readRun = async () =>
    (await pool.query("select run_id, client_id from shopify_import where shop = $1", [shop]))
      .rows[0];
  const installation = await server.openApp(idToken(publicApp));
  // The owner of a custom app can sign an ID token for the shop of another. Shopify refuses it.
  shopify.tokenFailures = [400];
  await expect(server.openApp(idToken(customApp))).rejects.toThrow(InvalidIdTokenError);
  await change(customApp, 1);
  expect(await countChanges()).toBe(0);
  await change(publicApp, 2);
  expect(await countChanges()).toBe(1);

  shopify.uninstall();
  await expect(server.graphql(installation, "{ shop { id } }")).rejects.toThrow(NoAccessError);
  await change(publicApp, 3);
  expect(await countChanges()).toBe(1);
  for (const app of [publicApp, customApp]) {
    const before = await readRun();
    await server.openApp(idToken(app));
    const after = await readRun();
    expect(after.client_id).toBe(app.clientId);
    expect(after.run_id, "a new import reads each product again").not.toBe(before.run_id);
    await change(app, 4);
  }
  expect(await countChanges()).toBe(2);
});

it("writes no data from a message of the database to the log", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  await passDays(7);
  await pool.query(`
    create function refuse() returns trigger language plpgsql
      as $$ begin raise exception 'The row has jane@example.test'; end $$;
    create trigger refuse before delete on store for each row
      when (old.id = '${storeId}') execute function refuse()`);
  try {
    const log = await deleteRemoved();
    expect(log).toContain(`Store ${storeId} is not deleted after the uninstall: P0001`);
    expect(log).not.toContain("jane");
  } finally {
    await pool.query("drop function refuse cascade");
  }
});

const NO_ANSWER: Failure[] = ["no answer", "no answer", "no answer"];
const openRefused = async (app: App, ...failures: Failure[]) => {
  shopify.tokenFailures = failures;
  await expect(server.openApp(idToken(app))).rejects.toThrow();
};
const appsOfShop = async () =>
  (
    await pool.query("select client_id from shopify_installation where shop = $1 order by 1", [
      shop,
    ])
  ).rows.map((row) => row.client_id);

it.each([400, 401, 403, 404])(
  "does not count the opening of a new app that Shopify refuses with %i",
  async (status) => {
    await server.openApp(idToken(publicApp));
    await openRefused(customApp, status);
    expect(await appsOfShop(), "while the first app is installed").toEqual(["public-app"]);
    await sendWebhook(publicApp, "app/uninstalled");
    await deleteAfter(6.9);
    await openRefused(customApp, status);
    expect(await storesOfShop()).toHaveLength(1);
    await deleteAfter(0.1);
    expect(await storesOfShop()).toEqual([]);
  },
);

it("keeps the opening of an app that Shopify confirmed before, also after a refusal", async () => {
  await server.openApp(idToken(publicApp));
  await server.openApp(idToken(customApp));
  await sendWebhook(publicApp, "app/uninstalled");
  await sendWebhook(customApp, "app/uninstalled");
  await openRefused(customApp, 403);
  expect(await appsOfShop()).toEqual(["custom-app", "public-app"]);
  await deleteAfter(30);
  expect(await storesOfShop()).toHaveLength(1);
});

it("gives 14 days in place of 7 when Shopify gives no answer for a new app", {
  timeout: 20_000, // The pauses between the tries need some seconds.
}, async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  await passDays(6.9);
  await openRefused(customApp, ...NO_ANSWER);
  expect(await deleteAfter(7)).toContain(`Store ${storeId} has no app now`);
  expect(await storesOfShop(), "7 days after the opening").toEqual([storeId]);

  // Neither a later opening nor a message about the new app moves this time.
  await openRefused(customApp, ...NO_ANSWER);
  await sendWebhook(customApp, "app/uninstalled");
  await openRefused(customApp, ...NO_ANSWER);
  await deleteAfter(0.05);
  expect(await storesOfShop()).toEqual([storeId]);
  expect(await deleteAfter(0.1)).toContain(`Store ${storeId} is deleted, 14 days after`);
  expect(await storesOfShop()).toEqual([]);
});

it("names a store without an app row in the log, and does not delete it", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await pool.query("delete from shopify_installation where shop = $1", [shop]);
  expect(await deleteAfter(40)).toContain(`Store ${storeId} has no access to Shopify`);
  expect(await storesOfShop()).toEqual([storeId]);
});

const daysToDeletion = async () => {
  const [found] = await findShopsWithoutAccess(pool, shop);
  return ((found?.deletionAt?.getTime() ?? Number.NaN) - Date.now()) / 86_400_000;
};

it.each([400, 401, 403])(
  "keeps the 14 days when Shopify gives no answer and later refuses the new app with %i",
  { timeout: 20_000 },
  async (status) => {
    await server.openApp(idToken(publicApp));
    const [storeId] = await storesOfShop();
    await sendWebhook(publicApp, "app/uninstalled");
    await passDays(6);
    await openRefused(customApp, ...NO_ANSWER);
    await openRefused(customApp, status);
    expect(await daysToDeletion()).toBeCloseTo(8, 1);
    await deleteAfter(2);
    // Also after a message about the new app, and with a token from before it.
    const idTokenBefore = idToken(customApp);
    await sendWebhook(customApp, "app/uninstalled");
    shopify.tokenFailures = [status, status];
    await expect(server.openApp(idTokenBefore)).rejects.toThrow();
    await expect(server.openApp(idToken(customApp))).rejects.toThrow();
    expect(await daysToDeletion()).toBeCloseTo(6, 1);
    await deleteAfter(5.9);
    expect(await storesOfShop()).toEqual([storeId]);
    await deleteAfter(0.1);
    expect(await storesOfShop()).toEqual([]);
  },
);

it("does not move the time of the deletion while Shopify decides about a new app", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  await passDays(6.9);
  shopify.tokenFailures = [403];
  const { asked, answer } = holdShopify();
  const opening = server.openApp(idToken(customApp)).catch((error) => error);
  await asked;
  expect(await daysToDeletion()).toBeCloseTo(0.1, 1);
  answer();
  expect(await opening).toBeInstanceOf(ShopifyError);
  expect(await daysToDeletion()).toBeCloseTo(0.1, 1);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("keeps the store when Shopify confirms the new app later", { timeout: 20_000 }, async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  await openRefused(customApp, ...NO_ANSWER);
  await passDays(13);
  await server.openApp(idToken(customApp));
  await deleteAfter(30);
  expect(await storesOfShop()).toEqual([storeId]);

  // The app only loses its access now, so the operator must decide.
  shopify.uninstall();
  const installation = { clientId: customApp.clientId, shop };
  await expect(server.graphql(installation, "{ shop { id } }")).rejects.toThrow(NoAccessError);
  expect(await deleteAfter(30)).toContain(`Store ${storeId} has no access to Shopify`);
  await sendWebhook(customApp, "app/uninstalled");
  await deleteAfter(6.9);
  expect(await storesOfShop()).toEqual([storeId]);
  await deleteAfter(0.1);
  expect(await storesOfShop()).toEqual([]);
});

/** The access of the people and of the secret keys ended. */
const isClosed = async () =>
  (
    await pool.query(
      `select ${hasLeft("store.id")} as closed from store
       join shopify_shop on store_id = store.id where domain = $1`,
      [shop],
    )
  ).rows[0].closed;
/** A token from this number of seconds before the present. */
const tokenFrom = (seconds: number, app = publicApp) => {
  const nbf = Math.floor(Date.now() / 1000) - seconds;
  return idToken(app, { nbf, exp: nbf + 60 });
};
/** The next second starts, so that a time in full seconds is newer than all times before. */
const nextSecond = () => sleep(1001 - (Date.now() % 1000));

it.each([
  { answer: "a refusal of the token", failures: [400] },
  { answer: "a refusal", failures: [403] },
  { answer: "no answer", failures: NO_ANSWER },
])(
  "changes nothing for a token from before the uninstall and $answer",
  {
    timeout: 20_000,
  },
  async ({ failures }) => {
    await server.openApp(tokenFrom(30));
    await sendWebhook(publicApp, "app/uninstalled");
    expect(await isClosed()).toBe(true);
    shopify.tokenFailures = [...failures];
    await expect(server.openApp(tokenFrom(20))).rejects.toThrow();
    expect(await isClosed()).toBe(true);
    // The message comes again after that.
    await sendWebhook(publicApp, "app/uninstalled", inHours(-0.001));
    await deleteAfter(6.9);
    expect(await isClosed()).toBe(true);
    expect(await storesOfShop()).toHaveLength(1);
    await deleteAfter(0.1);
    expect(await storesOfShop()).toEqual([]);
  },
);

it.each([20, 0])(
  "ends the access when the message about the uninstall comes after a refused token from %i seconds ago",
  async (seconds) => {
    await server.openApp(tokenFrom(30));
    await passDays(1);
    await nextSecond();
    const token = tokenFrom(seconds);
    const uninstalledAt = new Date();
    shopify.uninstall();
    shopify.tokenFailures = [400];
    await expect(server.openApp(token)).rejects.toThrow(InvalidIdTokenError);
    await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
    expect(await isClosed()).toBe(true);
    await deleteAfter(7);
    expect(await storesOfShop()).toEqual([]);
  },
);

it("waits with the deletion for a newer token, but gives the access back only with new tokens", {
  timeout: 30_000,
}, async () => {
  await server.openApp(tokenFrom(30));
  const [storeId] = await storesOfShop();
  const uninstalledAt = new Date();
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  // The merchant comes back in the same second, or later.
  for (const pause of [async () => {}, nextSecond]) {
    await pause();
    await openRefused(publicApp, ...NO_ANSWER);
    await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
    expect(await isClosed(), "Shopify did not confirm it").toBe(true);
    expect(await deleteAfter(30)).toContain(`Store ${storeId} has no access to Shopify`);
    expect(await storesOfShop()).toEqual([storeId]);
  }
  await server.openApp(idToken(publicApp));
  expect(await isClosed()).toBe(false);
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  expect(await isClosed(), "an old message").toBe(false);

  await sendWebhook(publicApp, "app/uninstalled");
  expect(await isClosed()).toBe(true);
  await deleteAfter(7);
  expect(await storesOfShop()).toEqual([]);
});

it("ends the access of a merchant who came back when shop/redact is late, until they open the app", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  await nextSecond();
  await server.openApp(idToken(publicApp));
  await passDays(2.5);
  expect(await isClosed()).toBe(false);

  shopify.graphqlFailures = [403];
  await sendWebhook(publicApp, "shop/redact");
  expect(await isClosed()).toBe(true);
  await deleteAfter(6.9);
  expect(await storesOfShop()).toEqual([storeId]);

  await server.openApp(idToken(publicApp));
  expect(await isClosed()).toBe(false);
  await deleteAfter(30);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("ends the access also when the message comes after an opening without an answer", {
  timeout: 20_000,
}, async () => {
  await server.openApp(tokenFrom(30));
  const [storeId] = await storesOfShop();
  const uninstalledAt = new Date();
  shopify.uninstall();
  await pool.query(
    "update shopify_installation set access_expires_at = now() - interval '1 hour' where shop = $1",
    [shop],
  );
  await nextSecond();
  await openRefused(publicApp, ...NO_ANSWER);
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  expect(await isClosed()).toBe(true);
  await deleteAfter(30);
  expect(await storesOfShop(), "a newer token says that the app is there").toEqual([storeId]);
  await server.openApp(idToken(publicApp));
  expect(await isClosed()).toBe(false);
});

it("keeps the store for a token from after the uninstall and before its late message", {
  timeout: 20_000,
}, async () => {
  await server.openApp(tokenFrom(30));
  await passDays(1);
  await sendWebhook(publicApp, "app/uninstalled", new Date(Date.now() - 20_000));
  shopify.tokenFailures = [...NO_ANSWER];
  await expect(server.openApp(tokenFrom(10))).rejects.toThrow();
  expect(await isClosed()).toBe(true);
  await deleteAfter(30);
  expect(await storesOfShop()).toHaveLength(1);
});

it("uses the time of the last uninstall, and keeps the time of the deletion", async () => {
  await server.openApp(tokenFrom(50));
  await passDays(1);
  const uninstall = (seconds: number) =>
    sendWebhook(publicApp, "app/uninstalled", new Date(Date.now() - seconds * 1000));
  await uninstall(40);
  await passDays(1);
  await uninstall(10);
  expect(await daysToDeletion()).toBeCloseTo(6, 1);
  // An older message comes again, and changes nothing.
  await uninstall(40);
  shopify.tokenFailures = [400];
  await expect(server.openApp(tokenFrom(20))).rejects.toThrow(InvalidIdTokenError);
  expect(await isClosed()).toBe(true);
  await deleteAfter(6);
  expect(await storesOfShop()).toEqual([]);
});

it("deletes the store when Shopify refuses a token of the same second after the message", async () => {
  await server.openApp(tokenFrom(30));
  await passDays(1);
  await nextSecond();
  await sendWebhook(publicApp, "app/uninstalled");
  shopify.tokenFailures = [400];
  await expect(server.openApp(tokenFrom(0))).rejects.toThrow(InvalidIdTokenError);
  expect(await isClosed()).toBe(true);
  await deleteAfter(7);
  expect(await storesOfShop()).toEqual([]);
});

/** The clock of Shopify is 4 seconds ahead. Gives a full second of it. */
const shopifySecond = async () => {
  await nextSecond();
  return Math.floor(Date.now() / 1000) * 1000 + 4000;
};

it("ends the access and deletes the store also when the clock of Shopify is ahead", async () => {
  const second = await shopifySecond();
  await server.openApp(tokenFrom(-4));
  await sendWebhook(publicApp, "app/uninstalled", new Date(second + 1500));
  expect(await isClosed()).toBe(true);
  await deleteAfter(6.9);
  expect(await storesOfShop()).toHaveLength(1);
  await deleteAfter(0.2);
  expect(await storesOfShop()).toEqual([]);
});

it("does not delete the store when the uninstall and the return have the same second", async () => {
  await server.openApp(tokenFrom(30));
  const [storeId] = await storesOfShop();
  await passDays(1);
  const second = await shopifySecond();
  // The merchant removed the app 0.7 seconds after the start of this second, and came back after 0.9.
  await server.openApp(tokenFrom(-4));
  const uninstalledAt = new Date(second + 700);
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  expect(await isClosed(), "the uninstall is possibly the last event").toBe(true);
  expect(await deleteAfter(30)).toContain(`Store ${storeId} has no access to Shopify`);
  expect(await storesOfShop()).toEqual([storeId]);
  await server.openApp(idToken(publicApp));
  expect(await isClosed()).toBe(false);
});

it("gives the access back at once when the merchant comes back in the same second", async () => {
  await server.openApp(tokenFrom(30));
  await nextSecond();
  const uninstalledAt = new Date();
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  await server.openApp(idToken(publicApp));
  expect(await isClosed()).toBe(false);
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  expect(await isClosed()).toBe(false);
  await deleteAfter(30);
  expect(await storesOfShop()).toHaveLength(1);
});

it("gives no access back for a new app before Shopify confirms it", {
  timeout: 20_000,
}, async () => {
  await server.openApp(idToken(publicApp));
  await sendWebhook(publicApp, "app/uninstalled");
  for (const failures of [[403], [400], NO_ANSWER] satisfies Failure[][]) {
    await openRefused(customApp, ...failures);
    expect(await isClosed()).toBe(true);
  }
  await server.openApp(idToken(customApp));
  expect(await isClosed()).toBe(false);
});

it("keeps the access of a store that only lost its tokens, and does not give it back with a restore", async () => {
  const installation = await server.openApp(idToken(publicApp));
  shopify.uninstall();
  await expect(server.graphql(installation, "{ shop { id } }")).rejects.toThrow(NoAccessError);
  expect(await isClosed()).toBe(false);

  await server.openApp(idToken(publicApp));
  await sendWebhook(publicApp, "app/uninstalled");
  // scripts/server.sh does this after a restore.
  await pool.query("update shopify_installation set opened_at = now() where shop = $1", [shop]);
  expect(await isClosed()).toBe(true);
  await deleteAfter(30);
  expect(await storesOfShop()).toHaveLength(1);
  await server.openApp(idToken(publicApp));
  expect(await isClosed()).toBe(false);
});

it("keeps the best result of two openings of a new app at the same time", {
  timeout: 20_000,
}, async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  const openTwo = async (...failures: Failure[]) => {
    shopify.tokenFailures = failures;
    // PostgreSQL gives the lock in the sequence of the requests. So both openings are saved before
    // Shopify gets the request of the first one.
    const blocker = await pool.connect();
    await blocker.query("begin");
    await blocker.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [shop]);
    const first = server.openApp(idToken(customApp)).catch((error) => error);
    await waitForLock();
    const second = otherServer.openApp(idToken(customApp)).catch((error) => error);
    await waitForLock(2);
    await blocker.query("rollback");
    blocker.release();
    return Promise.all([first, second]);
  };
  await openTwo(403, 403);
  expect(await appsOfShop(), "two refusals").toEqual(["public-app"]);

  await openTwo(403, ...NO_ANSWER);
  await deleteAfter(8);
  expect(await storesOfShop(), "a refusal and no answer").toEqual([storeId]);

  // The second opening can ask Shopify first.
  const answers = await openTwo(403);
  expect(answers).toContainEqual({ clientId: customApp.clientId, shop });
  expect(answers).toContainEqual(expect.any(ShopifyError));
  await deleteAfter(30);
  expect(await storesOfShop(), "a refusal and a confirmation").toEqual([storeId]);
});

/** Opens a new app. A different opening changes its row after it is saved, and before it asks Shopify. */
async function openAndChange(change: string) {
  const [blocker, other] = await Promise.all([pool.connect(), pool.connect()]);
  const lock = "select pg_advisory_xact_lock(hashtextextended($1, 0))";
  await blocker.query("begin");
  await blocker.query(lock, [shop]);
  const opening = server.openApp(idToken(customApp)).catch((error) => error);
  await waitForLock();
  // PostgreSQL gives the lock in the sequence of the requests.
  await other.query("begin");
  const isNext = other.query(lock, [shop]);
  await waitForLock(2);
  await blocker.query("rollback");
  await isNext;
  expect(
    (await other.query(`${change} where shop = $1 and client_id = $2`, [shop, customApp.clientId]))
      .rowCount,
  ).toBe(1);
  await other.query("commit");
  blocker.release();
  other.release();
  expect(await opening).toBeInstanceOf(ShopifyError);
}

it("keeps the store after an opening without an answer when Shopify refuses a different one first", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  shopify.tokenFailures = [...NO_ANSWER];
  // The refusal does this.
  await openAndChange("delete from shopify_installation");
  await openRefused(customApp, 403);

  await deleteAfter(13.9);
  expect(await storesOfShop()).toEqual([storeId]);
  await deleteAfter(0.2);
  expect(await storesOfShop()).toEqual([]);
});

it("keeps the store when Shopify refuses an opening, and the server stops during a later one", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  shopify.tokenFailures = [403];
  // The later opening is saved, and its server then stops.
  await openAndChange("update shopify_installation set opened_at = clock_timestamp()");

  await deleteAfter(13.9);
  expect(await storesOfShop()).toEqual([storeId]);
  await deleteAfter(0.2);
  expect(await storesOfShop()).toEqual([]);
});

it("keeps the store for some days when the server stops before Shopify confirms a new app", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  await passDays(7);
  const { asked, answer } = holdShopify();
  const opening = server.openApp(idToken(customApp)).catch((error) => error);
  await asked;
  await pool.query(
    "select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and granted",
  );
  await deleteRemoved();
  answer();
  expect(await opening).toBeInstanceOf(Error);
  await deleteAfter(6.9);
  expect(await storesOfShop()).toEqual([storeId]);
  await deleteAfter(0.1);
  expect(await storesOfShop()).toEqual([]);
});

it("keeps the store of a merchant who comes back when the server stops during the opening", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  await passDays(7);
  const { asked, answer } = holdShopify();
  const opening = server.openApp(idToken(publicApp)).catch((error) => error);
  await asked;
  // PostgreSQL sees the same when the process of the server ends.
  const { rowCount } = await pool.query(
    "select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and granted",
  );
  expect(rowCount).toBe(1);
  await deleteRemoved();
  answer();
  expect(await opening).toBeInstanceOf(Error);
  expect(await storesOfShop()).toEqual([storeId]);
});

it("keeps a store when the clock of Shopify is some seconds ahead", async () => {
  const seconds = Math.floor(Date.now() / 1000);
  const ahead = { nbf: seconds + 6, exp: seconds + 66 };
  const beforeOpening = new Date((seconds + 4) * 1000);
  shopify.aheadMs = 6000;
  const installation = await server.openApp(idToken(publicApp, ahead));
  await sendWebhook(publicApp, "app/uninstalled", beforeOpening);
  await expect(server.accessToken(installation)).resolves.toBeTruthy();

  await sendWebhook(publicApp, "app/uninstalled", inHours(1));
  shopify.tokenFailures = [403, 403];
  await expect(server.openApp(idToken(publicApp, ahead))).rejects.toThrow(ShopifyError);
  // A second opening does not take the time of the first one back.
  await expect(server.openApp(idToken(publicApp))).rejects.toThrow(ShopifyError);
  await sendWebhook(publicApp, "app/uninstalled", beforeOpening);
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);
});

it("keeps the time of a refused opening when it refreshes the tokens after that", async () => {
  const installation = await openWithOldToken();
  await passDays(1);
  shopify.tokenFailures = [403];
  await expect(server.openApp(idToken(publicApp))).rejects.toThrow(ShopifyError);
  await server.accessToken(installation);
  shopify.uninstall();
  await sendWebhook(publicApp, "app/uninstalled", inHours(-1));
  await deleteAfter(7);
  expect(await storesOfShop()).toHaveLength(1);
});

it("gives 7 days after the last uninstall, also when shop/redact comes for the first app", async () => {
  await server.openApp(idToken(publicApp));
  await server.openApp(idToken(customApp));
  const [storeId] = await storesOfShop();
  await sendWebhook(publicApp, "app/uninstalled");
  expect(webhookLog, "the custom app is installed").toEqual([]);
  await passDays(2);
  await sendWebhook(customApp, "app/uninstalled");
  await sendWebhook(publicApp, "shop/redact", inHours(0.1));
  await sendWebhook(customApp, "app/uninstalled");
  expect(webhookLog).toHaveLength(1);
  expect(webhookLog[0]).toMatch(`Store ${storeId} has no app now`);
  const [time = ""] = webhookLog[0]?.match(/\d{4}-\S+Z/) ?? [];
  expect(Math.abs(Date.parse(time) - inHours(7 * 24).getTime())).toBeLessThan(60_000);
  expect(await storesOfShop()).toHaveLength(1);
  await deleteAfter(6.9);
  expect(await storesOfShop()).toHaveLength(1);
  await deleteAfter(0.1);
  expect(await storesOfShop()).toEqual([]);
});

it("deletes the other stores when it cannot delete the first one", {
  timeout: 20_000, // The deletion waits 5 seconds for a store with a lock.
}, async () => {
  const locked = shop;
  const storeIds: StoreId[] = [];
  for (const [index, domain] of [locked, `second-${shop}`, `third-${shop}`].entries()) {
    shop = domain;
    await server.openApp(idToken(publicApp));
    storeIds.push(...(await storesOfShop()));
    await sendWebhook(publicApp, "app/uninstalled");
    // The oldest is first.
    await passDays(10 - index);
  }
  const countThem = async () =>
    (await pool.query("select from store where id = any($1)", [storeIds])).rowCount;
  await deleteRemoved(pool, AbortSignal.abort());
  expect(await countThem(), "the server stops").toBe(3);

  const blocker = await pool.connect();
  try {
    await blocker.query("begin");
    await blocker.query("select from shopify_import where shop = $1 for update", [locked]);
    const deletion = deleteRemoved();
    await waitForLock();
    // The import has this lock, and changes the store after that.
    await blocker.query("select from store where id = $1 for update nowait", [storeIds[0]]);
    expect(await deletion).toContain(`Store ${storeIds[0]} is busy`);
  } finally {
    await blocker.query("rollback");
    blocker.release();
  }
  expect(await countThem()).toBe(1);
  await deleteRemoved();
  expect(await countThem()).toBe(0);
  const indexes = await pool.query("select from deleted_store where id = any($1)", [storeIds]);
  expect(indexes.rowCount, "the indexer deletes the index of each store").toBe(3);
});

it("finds the apps of a webhook by its shop, and tries the other secrets only when it can", async () => {
  const headers = (domain: string) => new Headers({ "x-shopify-shop-domain": domain });
  expect(await server.findWebhookApps(headers(shop)), "an unknown shop").toEqual([]);
  await server.openApp(idToken(publicApp));
  const first = await server.findWebhookApps(headers(shop.toUpperCase()));
  expect(first).toEqual([publicApp.clientId]);
  for (const wrong of [new Headers(), headers(""), headers(`${shop}.example.com`)]) {
    expect(await server.findWebhookApps(wrong)).toEqual([]);
  }

  const send = (app: App, options?: object) => {
    const body = "{}";
    const signed = headers(shop);
    signed.set("x-shopify-topic", "customers/redact");
    signed.set(
      "x-shopify-hmac-sha256",
      createHmac("sha256", app.secret).update(body).digest("base64"),
    );
    return server.receiveWebhook(signed, Buffer.from(body), options);
  };
  await send(publicApp, { first, onlyFirst: true });
  await expect(send(customApp, { first, onlyFirst: true })).rejects.toThrow(WrongSignatureError);
  await send(customApp, { first });
  await send(customApp);

  // Shopify sends `shop/redact` after the uninstall.
  await sendWebhook(publicApp, "app/uninstalled", inHours(1));
  expect(await server.findWebhookApps(headers(shop))).toEqual(first);
});
