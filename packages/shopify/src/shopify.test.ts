import { createHmac, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createCatalog, migrate, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createShopify,
  type Installation,
  InvalidIdTokenError,
  migrations,
  NoAccessError,
  ShopifyError,
  type ShopifyOptions,
} from "./index.ts";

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
    ...options,
  });
}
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
  #valid = new Set<string>();

  uninstall() {
    this.#valid.clear();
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
    this.#valid.add(access).add(refresh);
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
  const body = JSON.stringify(payload);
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
  await sendWebhook(publicApp, "app/uninstalled", uninstalledAt);
  await expect(server.accessToken(installation)).rejects.toThrow(NoAccessError);
});

it("asks Shopify before shop/redact deletes a store that looks installed", async () => {
  await server.openApp(idToken(publicApp));
  const [storeId] = await storesOfShop();
  if (!storeId) throw new Error("The shop has no store");
  const catalog = createCatalog(pool).forStore(storeId);
  await catalog.saveMarkets([{ id: "eu", currency: "EUR" }]);

  await sendWebhook(publicApp, "shop/redact");
  expect(await storesOfShop(), "the app is installed").toHaveLength(1);

  // Shopify did not deliver app/uninstalled.
  shopify.uninstall();
  shopify.graphqlFailures = ["no answer"];
  const redactedAt = inHours(50);
  await expect(sendWebhook(publicApp, "shop/redact", redactedAt)).rejects.toThrow(ShopifyError);
  expect(await storesOfShop(), "Shopify did not answer").toHaveLength(1);

  await sendWebhook(publicApp, "shop/redact", redactedAt);
  expect(await storesOfShop()).toEqual([]);
  expect((await pool.query("select from market where store_id = $1", [storeId])).rowCount).toBe(0);
  await sendWebhook(publicApp, "shop/redact");
});

it("deletes the data of a closed store at shop/redact, but not of a merchant who came back", async () => {
  await server.openApp(idToken(publicApp));
  for (const status of [402, 403, 404, 423]) {
    shopify.graphqlFailures = [status];
    // The merchant came back 6 minutes after the uninstall.
    await sendWebhook(publicApp, "shop/redact", inHours(47.9));
    expect(await storesOfShop(), `${status}`).toHaveLength(1);
  }
  shopify.graphqlFailures = [402];
  await sendWebhook(publicApp, "shop/redact", inHours(50));
  expect(await storesOfShop()).toEqual([]);
});

it("can delete the data after a change of the encryption key", async () => {
  await server.openApp(idToken(publicApp));
  const changed = startServer({ encryptionKey: randomBytes(32) });
  await sendWebhook(publicApp, "shop/redact", inHours(24), {}, changed);
  expect(await storesOfShop()).toHaveLength(1);
  await sendWebhook(publicApp, "shop/redact", inHours(50), {}, changed);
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
  expect(await storesOfShop()).toHaveLength(1);

  // Now there are no tokens that the merchant can continue with.
  await sendWebhook(publicApp, "app/uninstalled");
  await sleep(1000);
  shopify.tokenFailures = [500, 500, 500];
  await expect(server.openApp(idToken(publicApp))).rejects.toThrow(ShopifyError);
  await sendWebhook(publicApp, "shop/redact");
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
  expect(await storesOfShop()).toHaveLength(1);
});

it("deletes the store after the last shop/redact of two apps without an uninstall webhook", async () => {
  await server.openApp(idToken(publicApp));
  await server.openApp(idToken(customApp));
  shopify.uninstall();
  await sendWebhook(customApp, "shop/redact", inHours(50));
  expect(await storesOfShop()).toHaveLength(1);
  await sendWebhook(publicApp, "shop/redact", inHours(50));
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
  await sendWebhook(publicApp, "app/uninstalled");
  await sendWebhook(customApp, "shop/redact");
  expect(await storesOfShop(), "the custom app was never on this shop").toHaveLength(1);

  await server.openApp(idToken(customApp));
  await sendWebhook(publicApp, "shop/redact");
  expect(await storesOfShop(), "the custom app is installed").toHaveLength(1);

  await sendWebhook(customApp, "app/uninstalled");
  await sendWebhook(customApp, "shop/redact");
  expect(await storesOfShop()).toEqual([]);
});
