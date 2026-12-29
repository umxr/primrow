// UMA-390: after the merchant removes the last app, nobody can use the store until its deletion. The
// shoppers still can, and the merchant gets all of it back.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { type MailServer, startMailServer } from "./mail-server.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { sendMany } from "./requests.ts";
import type { TimeDriver } from "./shopify-collections.test.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const PUBLIC_URL = "https://search.example.com";
const LINK = /#sign-in=([\w-]+)/;
const TEST_MS = 60_000;
/** The text tells what to do, and names no store. */
const REMOVED = /removed.*open Primrow/i;

let database: TestDatabase;
let shopify: FalseShopify;
let mail: MailServer;
/** The webhooks go to the first one. The second one must also know it. */
let server: PrimrowServer;
let other: PrimrowServer;

beforeAll(async () => {
  const [ownDatabase, ownShopify, ownMail, engine] = await Promise.all([
    startPostgres(),
    startFalseShopify(),
    startMailServer(),
    shareOpenSearch(),
  ]);
  [database, shopify, mail] = [ownDatabase, ownShopify, ownMail];
  const settings = {
    PUBLIC_URL,
    TRUSTED_PROXIES: "1",
    SMTP_URL: mail.url,
    EMAIL_FROM: "Primrow <primrow@example.com>",
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  };
  const start = async () => {
    const each = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
    await each.start();
    return each;
  };
  server = await start();
  other = await start();
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), other?.crash(), shopify?.close(), mail?.close()]);
  await database?.stop();
});

type Headers = Record<string, string>;
const send = (path: string, headers: Headers = {}, body?: unknown, from = server) =>
  fetch(from.url + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...headers,
      ...(body !== undefined && { "content-type": "application/json", origin: PUBLIC_URL }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
const askForLink = (email: string) => send("/auth/link", {}, { email });
const mailsTo = (email: string) => mail.mails.filter(({ to }) => to.includes(email));
async function readToken(email: string) {
  const { length } = mailsTo(email);
  expect((await askForLink(email)).status).toBe(202);
  await vi.waitUntil(() => mailsTo(email).length > length, { timeout: 5000 });
  return LINK.exec(mailsTo(email).at(-1)?.text ?? "")?.[1] ?? "no link";
}
async function signIn(email: string) {
  const response = await send("/auth/session", {}, { token: await readToken(email) });
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")?.split(";")[0] ?? "no cookie";
}

let shops = 0;
/** A store with a guest who signs in by email, and with a key of each type. */
async function newStore(guest = `guest-${shops}@example.com`) {
  const domain = `access-${++shops}.myshopify.com`;
  shopify.addShop(domain, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [{ id: 1, title: "Lamp" }],
    collections: [],
  });
  expect((await server.openApp(domain)).status).toBe(200);
  const post = async (path: string, body: object) => {
    const response = await server.asMerchant(domain, path, {
      method: "POST",
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { key: string };
  };
  await post("/v1/people", { email: guest, role: "owner" });
  const { key: secret } = await post("/v1/keys", { type: "secret", name: "Server" });
  const { key: open } = await post("/v1/keys", { type: "public", name: "Theme" });
  const id = await database.run(`select store_id from shopify_shop where domain = '${domain}'`);
  const cookie = await signIn(guest);
  const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
  const session = { cookie, "primrow-store": id };
  const search = (key: string, from = server) =>
    send("/v1/search?q=lamp&country=GB&locale=en", bearer(key), undefined, from);
  await vi.waitFor(
    async () => {
      const answer = (await (await search(open)).json()) as { products?: unknown[] };
      expect(answer.products).toHaveLength(1);
    },
    { timeout: 30_000, interval: 100 },
  );
  return { domain, guest, secret, open, id, cookie, session, bearer, search };
}
const expectRemoved = async (answer: Response, id: string, domain: string) => {
  const text = await answer.text();
  expect([answer.status, text]).toEqual([403, expect.stringMatching(REMOVED)]);
  for (const secret of [id, domain]) expect(text).not.toContain(secret);
};

it("ends the sessions and the secret keys with the uninstall, but not the search", {
  timeout: TEST_MS,
}, async () => {
  const store = await newStore();
  const { domain, guest, secret, open, id, cookie, session, bearer, search } = store;
  const unusedLink = await readToken(guest);
  expect((await send("/v1/keys", session)).status).toBe(200);
  expect((await send("/v1/keys", bearer(secret), undefined, other)).status).toBe(200);
  expect((await search(secret, other)).status).toBe(200);
  const key = { type: "secret", name: "Held" };
  const held = [
    await server.hold("/v1/filters", "PUT", { filters: [] }, { key: secret }),
    await server.hold("/v1/keys", "POST", key, { headers: { ...session, origin: PUBLIC_URL } }),
  ];

  expect((await server.uninstall(domain)).status).toBe(200);
  for (const each of [server, other]) {
    for (const path of ["/v1/keys", "/v1/rules/draft", "/v1/filters"]) {
      await expectRemoved(await send(path, session, undefined, each), id, domain);
      await expectRemoved(await send(path, bearer(secret), undefined, each), id, domain);
    }
    await expectRemoved(await send("/v1/people", session, undefined, each), id, domain);
    await expectRemoved(await send("/auth/session", { cookie }, undefined, each), id, domain);
  }
  for (const finish of held) expect(await finish(), "a request from before").toBe(403);
  await expectRemoved(await send("/auth/session", {}, { token: unusedLink }), id, domain);

  // A server keeps the key of a search for some seconds.
  await vi.waitFor(
    async () => {
      for (const each of [server, other])
        await expectRemoved(await search(secret, each), id, domain);
    },
    { timeout: 10_000, interval: 200 },
  );
  for (const each of [server, other]) {
    const answer = await search(open, each);
    expect(answer.status, "the theme can still have the blocks").toBe(200);
    expect(((await answer.json()) as { products: unknown[] }).products).toHaveLength(1);
    const events = {
      ...{ consent: true, session: randomUUID(), country: "GB" },
      events: [{ id: randomUUID(), type: "search", text: "lamp", locale: "en", total: 1 }],
    };
    expect((await send("/v1/events", bearer(open), events, each)).status).toBe(204);
  }
});

it("sends no email for the store, and gives a stranger no information", {
  timeout: TEST_MS,
}, async () => {
  const { domain, guest, secret } = await newStore();
  expect((await server.uninstall(domain)).status).toBe(200);
  const { length } = mailsTo(guest);
  const answers = [await askForLink(guest), await askForLink("nobody@example.com")];
  const [known, unknown] = await Promise.all(answers.map((each) => each.text()));
  expect(known).toBe(unknown);
  await sleep(500);
  expect(mailsTo(guest)).toHaveLength(length);

  const wrong = `${secret.slice(0, -4)}AAAA`;
  const refused = await send("/v1/keys", { authorization: `Bearer ${wrong}` });
  expect(refused.status).toBe(401);
  expect(await refused.text()).not.toMatch(REMOVED);
  expect((await send("/auth/session", { cookie: "__Host-primrow_session=wrong" })).status).toBe(
    401,
  );
});

it("keeps the access of a person to a different store", { timeout: TEST_MS }, async () => {
  const guest = "both@example.com";
  const gone = await newStore(guest);
  const stays = await newStore(guest);
  const { cookie } = stays;
  expect((await server.uninstall(gone.domain)).status).toBe(200);

  const answer = await send("/auth/session", { cookie });
  expect(answer.status).toBe(200);
  expect(((await answer.json()) as { stores: object[] }).stores).toEqual([
    { id: stays.id, name: stays.domain, role: "owner" },
  ]);
  expect((await send("/v1/keys", { cookie, "primrow-store": stays.id })).status).toBe(200);
  await expectRemoved(
    await send("/v1/keys", { cookie, "primrow-store": gone.id }),
    gone.id,
    gone.domain,
  );
  await signIn(guest);
});

it("does not count the session of a removed store as a wrong one", {
  timeout: TEST_MS,
}, async () => {
  const gone = await newStore();
  const { session } = await newStore();
  expect((await server.uninstall(gone.domain)).status).toBe(200);
  // Both persons work in the same office. This server never saw their sessions, as after a restart.
  const office = { "x-forwarded-for": "192.0.2.50" };
  const read = async (headers: Headers) =>
    (await send("/v1/keys", { ...headers, ...office }, undefined, other)).status;
  const statuses = await sendMany(150, () => read(gone.session));
  expect(new Set(statuses)).toEqual(new Set([403]));
  expect(await read(session)).toBe(200);
});

it("gives all of it back when the merchant opens the app again", { timeout: TEST_MS }, async () => {
  const { domain, guest, secret, open, cookie, session, bearer, search } = await newStore();
  const listKeys = async () => (await send("/v1/keys", session)).text();
  const keys = await listKeys();
  expect((await server.uninstall(domain)).status).toBe(200);
  await vi.waitFor(async () => expect((await search(secret, other)).status).toBe(403), {
    timeout: 10_000,
    interval: 200,
  });

  expect((await server.openApp(domain)).status).toBe(200);
  expect(await listKeys()).toBe(keys);
  await vi.waitFor(
    async () => expect((await send("/v1/keys", bearer(secret), undefined, other)).status).toBe(200),
    { timeout: 10_000, interval: 200 },
  );
  const people = (await (await send("/v1/people", session)).json()) as {
    people: { email?: string; role: string }[];
  };
  expect(people.people).toContainEqual(expect.objectContaining({ email: guest, role: "owner" }));
  expect((await send("/auth/session", { cookie })).status).toBe(200);
  expect((await search(open)).status).toBe(200);
  await vi.waitFor(async () => expect((await search(secret, other)).status).toBe(200), {
    timeout: 10_000,
    interval: 200,
  });
  await signIn(guest);
});

it("keeps the access of a store without access to Shopify and without an uninstall", {
  timeout: TEST_MS,
}, async () => {
  const { domain, secret, session, bearer } = await newStore();
  // The server does this when Shopify refuses the tokens.
  await database.run(
    `update shopify_installation set tokens = null, access_expires_at = null where shop = '${domain}'`,
  );
  expect((await send("/v1/keys", session)).status).toBe(200);
  expect((await send("/v1/keys", bearer(secret))).status).toBe(200);
});

it("gives the access back only when the merchant opens the app, also after a restore", {
  timeout: TEST_MS,
}, async () => {
  const { domain, secret, session, bearer, id } = await newStore();
  expect((await server.uninstall(domain)).status).toBe(200);
  // scripts/server.sh does this after a restore, because the merchant possibly came back.
  await database.run(`update shopify_installation set opened_at = now() where shop = '${domain}'`);
  await expectRemoved(await send("/v1/keys", session), id, domain);
  await expectRemoved(await send("/v1/keys", bearer(secret)), id, domain);
  expect((await server.openApp(domain)).status).toBe(200);
  expect((await send("/v1/keys", session)).status).toBe(200);
});

it("deletes nothing before the 7 days end", { timeout: TEST_MS }, async () => {
  const file = new URL("../../packages/shopify/src/acceptance-driver.ts", import.meta.url);
  if (!existsSync(file)) throw new Error("The part does not exist: no packages/shopify");
  const { driver } = (await import(file.href)) as { driver: TimeDriver };
  const { domain, session, id } = await newStore();
  expect((await server.uninstall(domain)).status).toBe(200);
  await driver.passTime(database.url, domain, 6 * 24 * 60);
  await expectRemoved(await send("/v1/keys", session), id, domain);
  expect((await server.openApp(domain)).status).toBe(200);
  expect((await send("/v1/keys", session)).status).toBe(200);
});
