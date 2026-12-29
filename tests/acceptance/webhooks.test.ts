// UMA-309: the server of a merchant gets a signed message for each publication of the rules.
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const WAIT = { timeout: 10_000, interval: 50 };
const OWNER = "1";
const EDITOR = "2";

interface Webhook {
  id: string;
  url: string;
  createdAt: string;
  waiting: number;
  madeBy?: { type: "person" | "key"; id: string };
  ledBy?: string[];
  secret?: string;
  lastAttempt?: { at: string; status?: number; error?: string };
}
interface Message {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
  event: { type: string; timestamp: string; data: { version: number; restoredFrom?: number } };
}

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
/** The usual settings: messages go only to public addresses, with https. */
let strict: PrimrowServer;
let shops = 0;
let shop: Shop;

/** The server of the merchant. */
let receiver: Server;
let messages: Message[];
/** Gives the status of the next answers. */
let answer: (message: Message) => number | Promise<number>;
let address: string;

beforeAll(async () => {
  database = await startPostgres();
  shopify = await startFalseShopify();
  const settings = { TRUSTED_PROXIES: "1", ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
  const make = (more: object) =>
    createPrimrowServer(database.url, shopify.url, undefined, { ...settings, ...more });
  server = await make({ WEBHOOKS_TO_PRIVATE_ADDRESSES: "true" });
  await server.start();
  strict = await make({});
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), strict?.crash(), shopify?.close()]);
  await database?.stop();
});
beforeEach(async () => {
  messages = [];
  answer = () => 204;
  receiver = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { url: path = "", headers } = request;
    const message = { path, headers, body, event: JSON.parse(body) };
    messages.push(message);
    const status = await answer(message);
    response.writeHead(status, { location: "/other" }).end("An answer that nobody reads");
  }).listen(0, "127.0.0.1");
  await once(receiver, "listening");
  address = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/primrow?token=abc`;
  shop = await installShop(server, shopify, `webhooks-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [],
    collections: [],
  });
});
afterEach(async () => {
  receiver.closeAllConnections();
  receiver.close();
  await once(receiver, "close");
});

async function add(url = address) {
  const response = await shop.send("POST", "webhooks", { url });
  expect(response.status).toBe(201);
  return (await response.json()) as Required<Pick<Webhook, "secret">> & Webhook;
}
const list = async () =>
  ((await (await shop.send("GET", "webhooks")).json()) as { webhooks: Webhook[] }).webhooks;
async function save() {
  const rules = [{ queries: ["shirt"], pin: [gid("Product", 1)] }];
  const saved = await shop.send("PUT", "rules/draft", { rules });
  return ((await saved.json()) as { version: number }).version;
}
async function publish(version?: number) {
  const body = { version: version ?? (await save()) };
  expect((await shop.send("POST", "rules/publish", body)).status).toBe(200);
  return body.version;
}
const versionsOf = (all: Message[]) => all.map(({ event }) => event.data.version);
const waitForVersions = (...expected: number[]) =>
  vi.waitFor(() => expect(versionsOf(messages)).toEqual(expected), WAIT);

/** As the libraries of standardwebhooks.com do it. */
function isSigned({ headers, body }: Message, secret: string) {
  const [id, time] = [headers["webhook-id"], headers["webhook-timestamp"]];
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${time}.${body}`).digest("base64");
  return headers["webhook-signature"] === `v1,${signature}`;
}

it("sends a signed message for each publication, and for no other change", async () => {
  const { secret, ...made } = await add();
  expect(made).toEqual({
    id: expect.any(String),
    url: address,
    createdAt: expect.any(String),
    waiting: 0,
    madeBy: { type: "key", id: expect.any(String) },
    ledBy: [expect.any(String)],
  });
  expect(Buffer.from(secret.replace(/^whsec_/, ""), "base64")).toHaveLength(32);
  await save();
  const first = await publish();
  // The same request again publishes nothing.
  await publish(first);
  const second = await publish();
  const restored = await shop.send("POST", `rules/versions/${first}/restore`, {});
  expect(restored.status).toBe(200);
  const third = ((await restored.json()) as { version: number }).version;
  await waitForVersions(first, second, third);
  await sleep(1500);
  expect(messages).toHaveLength(3);

  const now = Date.now();
  for (const message of messages) {
    expect(isSigned(message, secret)).toBe(true);
    expect(isSigned({ ...message, body: `${message.body} ` }, secret)).toBe(false);
    expect(message.path).toBe("/primrow?token=abc");
    expect(message.headers["content-type"]).toBe("application/json");
    expect(Math.abs(Number(message.headers["webhook-timestamp"]) * 1000 - now)).toBeLessThan(
      20_000,
    );
  }
  expect(new Set(messages.map(({ headers }) => headers["webhook-id"])).size).toBe(3);
  // The message tells nothing about the people or the rules.
  expect(messages.map(({ event }) => event)).toEqual([
    { type: "rules.published", timestamp: expect.any(String), data: { version: first } },
    { type: "rules.published", timestamp: expect.any(String), data: { version: second } },
    {
      type: "rules.published",
      timestamp: expect.any(String),
      data: { version: third, restoredFrom: first },
    },
  ]);
  const versions = await shop.send("GET", "rules/versions");
  const { versions: all } = (await versions.json()) as { versions: { publishedAt: string }[] };
  expect(messages.map(({ event }) => event.timestamp).reverse()).toEqual(
    all.map(({ publishedAt }) => publishedAt),
  );
  const [webhook] = await list();
  expect(webhook).toEqual({ ...made, lastAttempt: { at: expect.any(String), status: 204 } });
});

it("tries again, and keeps the order of the publications", async () => {
  const { secret } = await add();
  const statuses = [500, 302, 200, 200];
  answer = () => statuses.shift() ?? 200;
  const first = await publish();
  await waitForVersions(first);
  await vi.waitFor(async () => expect((await list())[0]?.lastAttempt?.status).toBe(500), WAIT);
  const second = await publish();
  expect((await list())[0]?.waiting).toBe(2);
  await vi.waitFor(() => expect(versionsOf(messages)).toEqual([first, first, first, second]), {
    ...WAIT,
    timeout: 30_000,
  });
  // The server does not follow the address of an answer 302.
  expect(messages.every(({ path }) => path === "/primrow?token=abc")).toBe(true);
  const ids = messages.map(({ headers }) => headers["webhook-id"]);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[1]).toBe(ids[2]);
  expect(ids[2]).not.toBe(ids[3]);
  // Each try has its own time, because a receiver refuses an old one.
  const times = messages.map(({ headers }) => Number(headers["webhook-timestamp"]));
  expect(times[2]).toBeGreaterThan(times[0] ?? 0);
  expect(messages.every((message) => isSigned(message, secret))).toBe(true);
  await vi.waitFor(async () => expect((await list())[0]?.waiting).toBe(0), WAIT);
}, 60_000);

it("loses no message when the server stops, and a slow receiver stops no other one", async () => {
  // This receiver never gives an answer.
  const slow = createServer(() => {}).listen(0, "127.0.0.1");
  await once(slow, "listening");
  await add(`http://127.0.0.1:${(slow.address() as AddressInfo).port}/`);
  await add();
  const first = await publish();
  await waitForVersions(first);

  answer = () => 503;
  const second = await publish();
  await waitForVersions(first, second);
  await server.crash();
  answer = () => 200;
  await server.start();
  await vi.waitFor(() => expect(versionsOf(messages).at(-1)).toBe(second), WAIT);
  await vi.waitFor(async () => expect((await list())[1]?.waiting).toBe(0), {
    ...WAIT,
    timeout: 40_000,
  });
  await vi.waitFor(
    async () => expect((await list())[0]?.lastAttempt?.error).toBe("No answer after 10 seconds"),
    { ...WAIT, timeout: 40_000 },
  );
  slow.closeAllConnections();
  slow.close();
}, 120_000);

it("sends nothing after the merchant removed the app, and continues after a return", async () => {
  const domain = `webhooks-${shops}.myshopify.com`;
  await add();
  answer = () => 503;
  const first = await publish();
  await waitForVersions(first);
  await vi.waitFor(async () => expect((await list())[0]?.lastAttempt?.status).toBe(503), WAIT);
  expect((await server.uninstall(domain)).status).toBe(200);
  // The next try is 2 seconds after the first one.
  await sleep(4000);
  expect(versionsOf(messages)).toEqual([first]);

  answer = () => 200;
  expect((await server.openApp(domain)).status).toBe(200);
  const second = await publish();
  await waitForVersions(first, first, second);
}, 30_000);

it("does not count a stop of the server as a failure of the receiver", async () => {
  await add();
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  answer = async () => {
    await released;
    return 200;
  };
  const version = await publish();
  await waitForVersions(version);
  const start = performance.now();
  expect(await server.stop()).toBe(0);
  // After 5 seconds, the server stops without the end of its work.
  expect(performance.now() - start).toBeLessThan(3000);
  release();
  await server.start();
  const [webhook] = await list();
  expect(webhook).toMatchObject({ waiting: 1 });
  expect(webhook).not.toHaveProperty("lastAttempt");
  // The next server sends it, when it is sure that the first one does not send it now.
  await vi.waitFor(async () => expect((await list())[0]?.waiting).toBe(0), {
    ...WAIT,
    timeout: 40_000,
  });
}, 60_000);

it("gives the webhooks only to an owner, and shows the secret one time", async () => {
  const { secret, id } = await add();
  expect(JSON.stringify(await list())).not.toContain(secret.slice(6));
  expect((await server.openApp(shop.domain, EDITOR)).status).toBe(200);
  const as = async (user: string, method: string, path: string, body?: object) => {
    const init = { method, ...(body && { body: JSON.stringify(body) }) };
    return (await server.asMerchant(shop.domain, `/v1/${path}`, init, user)).status;
  };
  // The address can contain a secret, such as the token in this test.
  for (const [method, path, body] of [
    ["GET", "webhooks"],
    ["POST", "webhooks", { url: address }],
    ["DELETE", `webhooks/${id}`],
  ] as const) {
    expect(await as(EDITOR, method, path, body), `${method} ${path}`).toBe(403);
    const byShopper = await shop.send(method, path, body, shop.publicKey);
    expect(byShopper.status, `${method} ${path}`).toBe(403);
  }
  expect(await as(OWNER, "GET", "webhooks")).toBe(200);

  // A different store cannot see or delete it.
  const other = await installShop(server, shopify, `webhooks-${++shops}.myshopify.com`, {
    ...{ locales: [{ locale: "en", published: true }], definitions: [], products: [] },
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    collections: [],
  });
  expect(await (await other.send("GET", "webhooks")).json()).toEqual({ webhooks: [] });
  expect((await other.send("DELETE", `webhooks/${id}`)).status).toBe(404);

  expect((await shop.send("DELETE", `webhooks/${id}`)).status).toBe(204);
  expect((await shop.send("DELETE", `webhooks/${id}`)).status).toBe(404);
  expect((await shop.send("DELETE", "webhooks/wrong")).status).toBe(404);
  await publish();
  await sleep(1500);
  expect(messages).toEqual([]);
  for (const text of [secret, address, "token=abc"]) expect(server.log).not.toContain(text);
});

it("tells who made each webhook, also after the key and the person are gone", async () => {
  const ask = async (method: string, path: string, body?: object, user = OWNER) => {
    const init = { method, ...(body && { body: JSON.stringify(body) }) };
    const response = await server.asMerchant(shop.domain, `/v1/${path}`, init, user);
    expect(response.status, `${method} ${path}`).toBeLessThan(300);
    return response.status === 204 ? undefined : await response.json();
  };
  expect((await server.openApp(shop.domain, EDITOR)).status).toBe(200);
  const { people } = (await ask("GET", "people")) as { people: { id: string; isYou: boolean }[] };
  const [owner, second] = [true, false].map((you) => people.find(({ isYou }) => isYou === you)?.id);
  await ask("PUT", `people/${second}`, { role: "owner" });

  const byPerson = (await ask("POST", "webhooks", { url: address })) as Webhook;
  expect(byPerson).toMatchObject({ madeBy: { type: "person", id: owner }, ledBy: [owner] });
  // The key hides the person, so the answer must also tell who made the key, and who gave them the role.
  const newKey = { type: "secret", name: "Second" };
  const key = (await ask("POST", "keys", newKey, EDITOR)) as { id: string; key: string };
  const response = await shop.send("POST", "webhooks", { url: address }, key.key);
  const byKey = (await response.json()) as Webhook;
  expect(byKey).toMatchObject({ madeBy: { type: "key", id: key.id }, ledBy: [owner, second] });

  await ask("DELETE", `keys/${key.id}`);
  await ask("PUT", `people/${second}`, { role: "viewer" });
  expect((await list()).map(({ id, madeBy, ledBy }) => ({ id, madeBy, ledBy }))).toEqual([
    { id: byPerson.id, madeBy: { type: "person", id: owner }, ledBy: [owner] },
    { id: byKey.id, madeBy: { type: "key", id: key.id }, ledBy: [owner, second] },
  ]);
});

it("makes no webhook for a request that started before its key or its role was gone", async () => {
  const send = (path: string, method: string, body?: object, user = OWNER) => {
    const init = { method, ...(body && { body: JSON.stringify(body) }) };
    return server.asMerchant(shop.domain, `/v1/${path}`, init, user);
  };
  const made = await send("keys", "POST", { type: "secret", name: "Late" });
  const { id, key } = (await made.json()) as { id: string; key: string };
  const byKey = await server.hold("/v1/webhooks", "POST", { url: address }, { key });
  expect((await send(`keys/${id}`, "DELETE")).status).toBe(204);
  expect(await byKey()).toBe(401);

  expect((await server.openApp(shop.domain, EDITOR)).status).toBe(200);
  const { people } = (await (await send("people", "GET")).json()) as {
    people: { id: string; isYou: boolean }[];
  };
  const second = `people/${people.find(({ isYou }) => !isYou)?.id}`;
  expect((await send(second, "PUT", { role: "owner" })).status).toBe(200);
  const from = { shop: shop.domain, user: EDITOR };
  const byPerson = await server.hold("/v1/webhooks", "POST", { url: address }, from);
  expect((await send(second, "PUT", { role: "editor" })).status).toBe(200);
  expect(await byPerson()).toBe(403);
  expect(await list()).toEqual([]);
});

it("refuses an address that cannot operate, and more than 10 webhooks", async () => {
  const refused = async (body: unknown) => {
    const response = await shop.send("POST", "webhooks", body);
    return { status: response.status, ...((await response.json()) as { error: string }) };
  };
  for (const url of [
    "example.com",
    "ftp://example.com/",
    "javascript:alert(1)",
    "https://name:password@example.com/",
    `https://example.com/${"a".repeat(2000)}`,
    1,
  ]) {
    expect(await refused({ url }), String(url).slice(0, 40)).toMatchObject({ status: 400 });
  }
  expect(await refused({})).toMatchObject({ status: 400 });
  await Promise.all(Array.from({ length: 10 }, () => add()));
  expect(await refused({ url: address })).toMatchObject({ status: 409 });
  expect(await list()).toHaveLength(10);
});

it("sends nothing to an address in the private network of the server", async () => {
  await strict.start();
  const send = (body: object) =>
    fetch(`${strict.url}/v1/webhooks`, {
      method: "POST",
      headers: { authorization: `Bearer ${shop.secretKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  for (const url of [
    "http://example.com/",
    "https://127.0.0.1/",
    "https://2130706433/",
    "https://0x7f.1/",
    "https://10.1.2.3/",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[fd00::1]/",
  ]) {
    expect((await send({ url })).status, url).toBe(400);
  }
  // Only the name server knows the address of a name, so the server examines it at each message.
  // The first server also sends, so it must not operate here.
  await server.stop();
  const { port } = receiver.address() as AddressInfo;
  let connections = 0;
  receiver.on("connection", () => connections++);
  expect((await send({ url: `https://localhost:${port}/` })).status).toBe(201);
  const headers = {
    authorization: `Bearer ${shop.secretKey}`,
    "content-type": "application/json",
  };
  const saved = await fetch(`${strict.url}/v1/rules/draft`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ rules: [] }),
  });
  const { version } = (await saved.json()) as { version: number };
  await fetch(`${strict.url}/v1/rules/publish`, {
    method: "POST",
    headers,
    body: JSON.stringify({ version }),
  });
  await vi.waitFor(async () => {
    const read = await fetch(`${strict.url}/v1/webhooks`, { headers });
    const { webhooks } = (await read.json()) as { webhooks: Webhook[] };
    expect(webhooks[0]?.lastAttempt?.error).toBe("The address is not public");
  }, WAIT);
  expect(connections).toBe(0);
  await strict.stop();
  await server.start();
}, 60_000);
