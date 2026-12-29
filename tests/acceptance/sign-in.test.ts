// UMA-307: a person signs in at the address of the server, without the Shopify admin.
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type MailServer, startMailServer } from "./mail-server.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { sendMany } from "./requests.ts";
import type { TimeDriver } from "./shopify-collections.test.ts";
import { type FalseShopify, type StaffMember, startFalseShopify } from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

interface Person {
  id: string;
  name: string;
  email?: string;
  role: string;
  /** The person can sign in without Shopify. */
  signIn: boolean;
  /** The person came by an invitation and never opened the app in Shopify. */
  isInvited: boolean;
  isYou: boolean;
  /** The IDs of the people who led to the invitation. The last one invited this person. */
  invitedBy?: string[];
  /** The IDs of the people who led to a higher role or to the sign-in. The last one gave it. */
  raisedBy?: string[];
}
interface Session {
  email: string;
  stores: { id: string; name: string; role: string }[];
}

const PUBLIC_URL = "https://search.example.com";
const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [],
  collections: [],
};
/** The user "1" of the false Shopify owns the account. */
const [OWNER, EDA, VIC] = ["1", "2", "3"];
const LINK = /https:\/\/search\.example\.com\/#sign-in=([\w-]+)/;

let database: TestDatabase;
let shopify: FalseShopify;
let mail: MailServer;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  [database, shopify, mail] = await Promise.all([
    startPostgres(),
    startFalseShopify(),
    startMailServer(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, undefined, {
    PUBLIC_URL,
    SMTP_URL: mail.url,
    EMAIL_FROM: "Primrow <primrow@example.com>",
    // Each test then comes from its own network.
    TRUSTED_PROXIES: "1",
  });
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close(), mail?.close()]);
  await database?.stop();
});

let client = 0;
beforeEach(() => {
  mail.mails.length = 0;
  mail.refuses = false;
  mail.isSilent = false;
  client++;
});

/** Sends a request as the page of the server does. */
const send = (
  path: string,
  {
    method = "GET",
    body,
    ...headers
  }: {
    method?: string;
    body?: unknown;
    cookie?: string;
    origin?: string;
    store?: string;
    authorization?: string;
  } = {},
) => {
  const { store, origin = PUBLIC_URL, cookie, authorization } = headers;
  return fetch(server.url + path, {
    method,
    headers: {
      "x-forwarded-for": `10.0.0.${client}`,
      ...(body !== undefined && { "content-type": "application/json" }),
      ...(method !== "GET" && origin && { origin }),
      ...(cookie && { cookie }),
      ...(authorization && { authorization }),
      ...(store && { "primrow-store": store }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
};
const askForLink = (email: string) => send("/auth/link", { method: "POST", body: { email } });

/** Gives the token of the newest email to this address. */
async function readToken(email: string, count = 1) {
  const received = () => mail.mails.filter(({ to }) => to.includes(email));
  await vi.waitUntil(() => received().length >= count, { timeout: 5000 });
  return LINK.exec(received().at(-1)?.text ?? "")?.[1] ?? "no link";
}
const useToken = (token: string) => send("/auth/session", { method: "POST", body: { token } });

/** Gives the cookie of a new session. */
async function signIn(email: string) {
  const count = mail.mails.filter(({ to }) => to.includes(email)).length + 1;
  expect((await askForLink(email)).status).toBe(202);
  const response = await useToken(await readToken(email, count));
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")?.split(";")[0] ?? "no cookie";
}
const readSession = async (cookie: string) =>
  (await (await send("/auth/session", { cookie })).json()) as Session;

/** Each shop has its own addresses, because an address can belong to more than one shop. */
async function newShop() {
  const number = ++shops;
  const domain = `sign-in-${number}.myshopify.com`;
  const source = shopify.addShop(domain, STORE);
  const address = (name: string) => `${name}${number}@example.com`;
  const staff = (name: string, changes: Partial<StaffMember> = {}): StaffMember => ({
    first_name: name,
    last_name: "Example",
    email: address(name.toLowerCase()),
    email_verified: true,
    account_owner: false,
    ...changes,
  });
  Object.assign(source.staff, {
    [OWNER]: staff("Olive", { account_owner: true }),
    [EDA]: staff("Eda"),
    [VIC]: staff("Vic"),
  });
  const open = async (user: string) => (await server.openApp(domain, user)).status;
  const inShopify = (user: string, method: string, path: string, body?: unknown) =>
    server.asMerchant(
      domain,
      path,
      { method, ...(body !== undefined && { body: JSON.stringify(body) }) },
      user,
    );
  const people = async () => {
    const response = await inShopify(OWNER, "GET", "/v1/people");
    return ((await response.json()) as { people: Person[] }).people;
  };
  const find = async (email: string) =>
    (await people()).find((person) => person.email?.toLowerCase() === email.toLowerCase());
  const change = async (email: string, changes: object) => {
    const { id } = (await find(email)) ?? {};
    return (await inShopify(OWNER, "PUT", `/v1/people/${id}`, changes)).status;
  };
  const invite = (email: string, role = "editor") =>
    inShopify(OWNER, "POST", "/v1/people", { email, role });
  expect(await open(OWNER)).toBe(200);
  return { domain, source, staff, address, open, inShopify, people, find, change, invite };
}

/** The owner and an editor of a shop, who can sign in without Shopify. */
async function shopWithSignIn() {
  const shop = await newShop();
  expect(await shop.open(EDA)).toBe(200);
  const [olive, eda] = [shop.address("olive"), shop.address("eda")];
  for (const email of [olive, eda]) expect(await shop.change(email, { signIn: true })).toBe(200);
  return { ...shop, olive, eda };
}

describe("a link by email", () => {
  it("signs a person in, and shows the store and the role", async () => {
    const { domain, olive } = await shopWithSignIn();
    expect((await askForLink(olive.toUpperCase())).status).toBe(202);
    const token = await readToken(olive);
    const [{ from, text } = { from: "", text: "" }] = mail.mails;
    expect(from).toBe("primrow@example.com");
    expect(text).toMatch(/^Subject: .*Primrow/m);

    const response = await useToken(token);
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie") ?? "";
    // The browser sends the cookie only to this server, and shows it to no script.
    expect(cookie).toMatch(/^__Host-/);
    for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) {
      expect(cookie).toContain(part);
    }
    expect(cookie).not.toMatch(/Domain/i);
    const expected = {
      email: olive,
      stores: [{ id: expect.any(String), name: domain, role: "owner" }],
    };
    expect(await response.json()).toEqual(expected);
    expect(await readSession(cookie.split(";")[0] ?? "")).toEqual(expected);
  });

  it("gives the same answer for an address without access, and sends no email", async () => {
    const { address, open, olive } = await shopWithSignIn();
    expect(await open(VIC)).toBe(200);
    const known = await askForLink(olive);
    const body = await known.text();
    for (const email of [address("nobody"), address("vic")]) {
      const answer = await askForLink(email);
      expect([answer.status, await answer.text()], email).toEqual([202, body]);
    }
    await readToken(olive);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(mail.mails.flatMap(({ to }) => to)).toEqual([olive]);
  });

  it("operates one time", async () => {
    const { olive } = await shopWithSignIn();
    await askForLink(olive);
    const token = await readToken(olive);
    const statuses = await Promise.all([1, 2, 3].map(async () => (await useToken(token)).status));
    expect(statuses.toSorted()).toEqual([200, 401, 401]);
    for (const wrong of [token, `${token}x`, "", "no"]) {
      const { status, headers } = await useToken(wrong);
      expect([400, 401], wrong).toContain(status);
      expect(headers.get("set-cookie")).toBeNull();
    }
  });

  it("does not fill the mailbox of a person", async () => {
    const { olive, eda } = await shopWithSignIn();
    for (let count = 0; count < 6; count++) expect((await askForLink(olive)).status).toBe(202);
    // The email to a different person proves that the server completed the requests before it.
    await askForLink(eda);
    await readToken(eda);
    expect(mail.mails.filter(({ to }) => to.includes(olive))).toHaveLength(3);
  });

  it("goes to one address 20 times on one day, also when an owner invites it again and again", async () => {
    const { address, invite, inShopify } = await newShop();
    const [stranger, last] = [address("stranger"), address("last")];
    const received = () => mail.mails.filter(({ to }) => to.includes(stranger)).length;
    // Each removal deletes the links that nobody used, and these have a limit of 3.
    for (let round = 1; round <= 7; round++) {
      const { id } = (await (await invite(stranger)).json()) as Person;
      for (let link = 0; link < 3; link++) expect((await askForLink(stranger)).status).toBe(202);
      const expected = Math.min(round * 3, 20);
      await vi.waitUntil(() => received() >= expected, { timeout: 5000 });
      if (round === 7) break;
      expect((await inShopify(OWNER, "DELETE", `/v1/people/${id}`)).status).toBe(204);
    }
    await invite(last);
    await askForLink(last);
    await readToken(last);
    expect(received()).toBe(20);
    // After the last one, the person gets no email for one hour. So its link operates until then.
    const texts = mail.mails.filter(({ to }) => to.includes(stranger)).map(({ text }) => text);
    expect(texts.at(18)).toContain("for 15 minutes");
    expect(texts.at(19)).toContain("for 60 minutes");
  });

  it("refuses a client that asks for very many links", async () => {
    const answers = await Promise.all(
      Array.from({ length: 60 }, (_, index) => askForLink(`many${index}@example.com`)),
    );
    const refused = answers.filter(({ status }) => status === 429);
    expect(refused.length).toBeGreaterThan(20);
    expect(Number(refused[0]?.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("goes only to the address in the settings, whatever the client says", async () => {
    const { olive } = await shopWithSignIn();
    const answer = await new Promise<number | undefined>((resolve, reject) => {
      const text = JSON.stringify({ email: olive });
      const headers = {
        host: "evil.example.com",
        "x-forwarded-host": "evil.example.com",
        origin: PUBLIC_URL,
        "content-type": "application/json",
        "content-length": text.length,
      };
      request(`${server.url}/auth/link`, { method: "POST", headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
        .on("error", reject)
        .end(text);
    });
    expect(answer).toBe(202);
    await readToken(olive);
    expect(mail.mails[0]?.text).not.toContain("evil");
  });

  it("writes only an error code to the log when the mail server refuses", async () => {
    const { olive } = await shopWithSignIn();
    mail.refuses = true;
    const before = server.log.length;
    expect((await askForLink(olive)).status).toBe(202);
    // The import of the shop can write its line first.
    await vi.waitUntil(() => /email/i.test(server.log.slice(before)), { timeout: 5000 });
    expect(server.log.slice(before)).not.toContain("example.com");

    // An email that did not go away does not count for the limit.
    for (let failures = 2; failures <= 4; failures++) {
      expect((await askForLink(olive)).status).toBe(202);
      const lines = () => server.log.slice(before).match(/email/gi)?.length ?? 0;
      await vi.waitUntil(() => lines() >= failures, { timeout: 5000 });
    }
    mail.refuses = false;
    await askForLink(olive);
    expect(await readToken(olive)).not.toBe("no link");
  });

  it("still operates when the mail server took the email but did not tell it", async () => {
    const { olive } = await shopWithSignIn();
    mail.isSilent = true;
    const before = server.log.length;
    expect((await askForLink(olive)).status).toBe(202);
    const token = await readToken(olive);
    await vi.waitUntil(() => /did not send/.test(server.log.slice(before)), { timeout: 5000 });
    expect((await useToken(token)).status).toBe(200);
  });
});

describe("a session", () => {
  it("ends also for a request that the person started before", async () => {
    const { olive } = await shopWithSignIn();
    const cookie = await signIn(olive);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const headers = { cookie, origin: PUBLIC_URL, "primrow-store": store };
    const hold = () =>
      server.hold("/v1/keys", "POST", { type: "secret", name: "Held" }, { headers });
    const [inTime, late] = [await hold(), await hold()];
    expect(await inTime()).toBe(201);
    expect((await send("/auth/session", { method: "DELETE", cookie })).status).toBe(204);
    expect(await late()).toBe(401);
  });

  it("permits what the role permits, in the selected store only", async () => {
    const [one, other] = [await shopWithSignIn(), await shopWithSignIn()];
    const [owner, editor] = [await signIn(one.olive), await signIn(one.eda)];
    const store = (await readSession(owner)).stores[0]?.id as string;
    const otherStore = (await readSession(await signIn(other.olive))).stores[0]?.id as string;
    const save = { method: "PUT", body: { rules: [], filters: [{ name: "vendor" }] } };
    const makeKey = { method: "POST", body: { type: "public", name: "Test" } };

    expect((await send("/v1/rules/draft", { cookie: editor, store })).status).toBe(200);
    expect((await send("/v1/rules/draft", { cookie: editor, store, ...save })).status).toBe(200);
    expect((await send("/v1/keys", { cookie: editor, store, ...makeKey })).status).toBe(403);
    expect((await send("/v1/keys", { cookie: owner, store, ...makeKey })).status).toBe(201);

    for (const wrong of [otherStore, "not an ID", undefined]) {
      const answer = await send("/v1/rules/draft", {
        cookie: owner,
        ...(wrong && { store: wrong }),
      });
      expect(answer.status, wrong).toBe(401);
    }
    const list = (await (await send("/v1/people", { cookie: editor, store })).json()) as {
      people: Person[];
    };
    expect(list.people.filter(({ isYou }) => isYou)).toMatchObject([{ email: one.eda }]);
  });

  it("operates while the same address sends many wrong sessions, which have a limit", async () => {
    const { olive, eda } = await shopWithSignIn();
    const cookie = await signIn(olive);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const wrong = () => `__Host-primrow_session=${randomBytes(32).toString("base64url")}`;
    const attack = (path: string, count: number, method = "GET") =>
      sendMany(count, () => send(path, { method, cookie: wrong(), store }));

    const answers = await attack("/v1/rules/draft", 300);
    const refused = answers.filter(({ status }) => status === 429);
    // A slow computer accepts more of them, because the limit is for a time.
    expect(answers.filter(({ status }) => status === 401).length).toBeLessThan(250);
    expect(refused.length).toBeGreaterThan(50);
    expect(Number(refused[0]?.headers.get("retry-after"))).toBeGreaterThan(0);
    // The page of the sign-in uses the same table.
    for (const method of ["GET", "DELETE"]) {
      const statuses = (await attack("/auth/session", 200, method)).map(({ status }) => status);
      expect(statuses, method).toContain(429);
    }

    const attacks = [];
    for (let count = 0; count < 10; count++) {
      attacks.push(attack("/v1/rules/draft", 30));
      expect((await send("/v1/rules/draft", { cookie, store })).status).toBe(200);
    }
    const newCookie = await signIn(eda);
    attacks.push(attack("/v1/rules/draft", 30));
    expect((await send("/v1/rules/draft", { cookie: newCookie, store })).status, "new").toBe(200);
    const signOut = await send("/auth/session", { method: "DELETE", cookie: newCookie });
    expect(signOut.status).toBe(204);
    expect((await send("/v1/rules/draft", { cookie: newCookie, store })).status, "ended").toBe(401);
    await Promise.all(attacks);
    client++;
    expect((await attack("/v1/rules/draft", 1))[0]?.status, "a different address").toBe(401);
  });

  it("does not replace a token or a key that is wrong", async () => {
    const { olive } = await shopWithSignIn();
    const cookie = await signIn(olive);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const authorization = "Bearer too-old";
    expect((await send("/v1/rules/draft", { cookie, store, authorization })).status).toBe(401);
    expect((await send("/v1/rules/draft", { cookie, store })).status).toBe(200);
  });

  it("gives no search, because a page of a different site can read the answer", async () => {
    const { olive } = await shopWithSignIn();
    const cookie = await signIn(olive);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    expect((await send("/v1/search?q=a&country=GB", { cookie, store })).status).toBe(401);
  });

  it("refuses a change that a page of a different site sends", async () => {
    const { olive } = await shopWithSignIn();
    const cookie = await signIn(olive);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const save = { method: "PUT", body: { rules: [] }, cookie, store };
    for (const origin of [
      "https://evil.example.com",
      "https://search.example.com.evil.com",
      "http://search.example.com",
      "null",
      "",
    ]) {
      expect((await send("/v1/rules/draft", { ...save, origin })).status, origin).toBe(403);
      expect((await send("/auth/session", { method: "DELETE", cookie, origin })).status).toBe(403);
      const body = { email: olive };
      expect((await send("/auth/link", { method: "POST", body, origin })).status).toBe(403);
      const token = { token: "a".repeat(43) };
      const start = await send("/auth/session", { method: "POST", body: token, origin });
      expect(start.status).toBe(403);
    }
    expect((await send("/v1/rules/draft", save)).status).toBe(200);
  });

  it("ends on the server when the person signs out", async () => {
    const { olive } = await shopWithSignIn();
    const [cookie, other] = [await signIn(olive), await signIn(olive)];
    const answer = await send("/auth/session", { method: "DELETE", cookie });
    expect(answer.status).toBe(204);
    expect(answer.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect((await send("/auth/session", { cookie })).status).toBe(401);
    expect((await send("/auth/session", { cookie: other })).status, "a second device").toBe(200);
    expect((await send("/auth/session")).status, "no cookie").toBe(401);
  });

  it("shows all stores of an address, each one with its own role", async () => {
    const [one, two] = [await newShop(), await newShop()];
    const agency = `agency${client}@example.com`;
    expect((await one.invite(agency, "owner")).status).toBe(201);
    expect((await two.invite(agency, "viewer")).status).toBe(201);
    const cookie = await signIn(agency);
    const { stores } = await readSession(cookie);
    expect(stores.map(({ name, role }) => [name, role]).toSorted()).toEqual([
      [one.domain, "owner"],
      [two.domain, "viewer"],
    ]);
    const statuses = stores.map(async ({ id, role }) => {
      const body = { rules: [] };
      return [
        role,
        (await send("/v1/rules/draft", { method: "PUT", body, cookie, store: id })).status,
      ];
    });
    expect((await Promise.all(statuses)).toSorted()).toEqual([
      ["owner", 200],
      ["viewer", 403],
    ]);
  });
});

describe("the access of a person", () => {
  it("starts only when an owner permits it, and stops immediately", async () => {
    const { eda, change, inShopify, open, address, find } = await shopWithSignIn();
    const cookie = await signIn(eda);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    expect((await send("/v1/rules/draft", { cookie, store })).status).toBe(200);
    expect(await change(eda, { signIn: false })).toBe(200);
    expect((await send("/v1/rules/draft", { cookie, store })).status).toBe(401);
    expect((await send("/auth/session", { cookie })).status).toBe(401);
    expect((await inShopify(EDA, "GET", "/v1/rules/draft")).status, "in Shopify").toBe(200);
    // A person who took the cookie must not come back together with the permission.
    expect(await change(eda, { signIn: true })).toBe(200);
    expect((await send("/v1/rules/draft", { cookie, store })).status, "the old session").toBe(401);
    expect(await signIn(eda)).toMatch(/primrow_session/);

    expect(await open(VIC)).toBe(200);
    expect(await find(address("vic"))).toMatchObject({ signIn: false, isInvited: false });
    const vic = await find(address("vic"));
    const own = await inShopify(VIC, "PUT", `/v1/people/${vic?.id}`, {
      role: "editor",
      signIn: true,
    });
    expect(own.status, "an editor cannot permit it").toBe(403);
  });

  it("also stops a request that the person started before", async () => {
    const { eda, change } = await shopWithSignIn();
    const cookie = await signIn(eda);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const body = { rules: [] };
    const late = await server.hold("/v1/rules/draft", "PUT", body, {
      headers: { cookie, origin: PUBLIC_URL, "primrow-store": store },
    });
    expect(await change(eda, { signIn: false })).toBe(200);
    expect([401, 403]).toContain(await late());
  });

  it("ends also when the same person sends changes at that time", async () => {
    const { eda, change, address, invite, find } = await shopWithSignIn();
    expect(await change(eda, { role: "owner" })).toBe(200);
    expect((await invite(address("guest"))).status).toBe(201);
    const guest = await find(address("guest"));
    const cookie = await signIn(eda);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const list = (await (await send("/v1/people", { cookie, store })).json()) as {
      people: Person[];
    };
    const own = list.people.find(({ isYou }) => isYou)?.id;

    // The changes wait for this lock. The change of the other owner is the first one.
    const lock = database.run(
      `select from store where id = '${store}' for update; select pg_sleep(1.5)`,
    );
    await sleep(500);
    const revoke = change(eda, { signIn: false });
    await sleep(300);
    const from = { method: "POST", cookie, store };
    const late = Promise.all([
      send(`/v1/people/${own}`, { ...from, method: "PUT", body: { role: "owner", signIn: true } }),
      send("/v1/keys", { ...from, body: { type: "secret", name: "Late" } }),
      send("/v1/people", { ...from, body: { email: "late@example.com", role: "owner" } }),
      send(`/v1/people/${guest?.id}`, { ...from, method: "DELETE" }),
    ]);
    await lock;
    expect(await revoke).toBe(200);
    expect((await late).map(({ status }) => status)).toEqual([403, 403, 403, 403]);
    expect((await send("/v1/rules/draft", { cookie, store })).status).toBe(401);
  });

  it("is not for a different address that only looks the same", async () => {
    // Some databases change both of these letters to "i" and "k" when they make small letters.
    for (const [name, similar] of [
      ["victim", "v\u0130ctim"],
      ["kim", "\u212Aim"],
    ] as const) {
      const [evil, shop] = [await newShop(), await newShop()];
      const address = shop.address(name);
      evil.source.staff[EDA] = evil.staff("Eda", { email: address.replace(name, similar) });
      shop.source.staff[EDA] = shop.staff("Eda", { email: address });
      for (const { open, people, inShopify } of [evil, shop]) {
        expect(await open(EDA)).toBe(200);
        const eda = (await people()).find((person) => person.name === "Eda Example");
        const changes = { role: "owner", signIn: true };
        const answer = await inShopify(OWNER, "PUT", `/v1/people/${eda?.id}`, changes);
        expect(answer.status).toBe(200);
      }
      const { stores } = await readSession(await signIn(address));
      expect(stores.map((store) => store.name)).toEqual([shop.domain]);

      const guests = await newShop();
      const guest = guests.address(name);
      expect((await guests.invite(guest, "owner")).status).toBe(201);
      guests.source.staff[EDA] = guests.staff("Eda", { email: guest.replace(name, similar) });
      expect(await guests.open(EDA)).toBe(200);
      expect(await guests.find(guest)).toMatchObject({ isInvited: true });
    }
  });

  it("needs an address that Shopify verified", async () => {
    const { source, staff, open, people, inShopify } = await newShop();
    source.staff[EDA] = staff("Eda", { email_verified: false });
    expect(await open(EDA)).toBe(200);
    const eda = (await people()).find(({ name }) => name === "Eda Example");
    const changes = { role: "editor", signIn: true };
    expect((await inShopify(OWNER, "PUT", `/v1/people/${eda?.id}`, changes)).status).toBe(409);
  });
});

describe("an invitation", () => {
  it("gives a role to an address, and an owner can take it back", async () => {
    const { address, invite, find, inShopify } = await newShop();
    const guest = address("guest");
    const made = await invite(guest, "viewer");
    expect(made.status).toBe(201);
    const person = (await made.json()) as Person;
    expect(person).toMatchObject({
      email: guest,
      role: "viewer",
      signIn: true,
      isInvited: true,
      isYou: false,
    });
    expect(await find(guest)).toEqual(person);
    expect((await invite(guest.toUpperCase())).status, "the same address again").toBe(409);

    const cookie = await signIn(guest);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    expect((await send("/v1/rules/draft", { cookie, store })).status).toBe(200);
    expect((await inShopify(OWNER, "DELETE", `/v1/people/${person.id}`)).status).toBe(204);
    expect((await inShopify(OWNER, "DELETE", `/v1/people/${person.id}`)).status).toBe(404);
    expect((await send("/v1/rules/draft", { cookie, store })).status).toBe(401);
    expect(await find(guest)).toBeUndefined();
  });

  it("refuses a text that is not an address, and a role that does not exist", async () => {
    const { invite, address } = await newShop();
    for (const wrong of ["", "guest", "a@b", "a@example.com, b@example.com", "a\r\n@example.com"]) {
      expect((await invite(wrong)).status, wrong).toBe(400);
    }
    expect((await invite(address("guest"), "admin")).status).toBe(400);
  });

  it("becomes the Shopify user with the same verified address", async () => {
    const { source, staff, address, invite, open, people, inShopify } = await newShop();
    const [eda, vic] = [address("eda"), address("vic")];
    for (const email of [eda, vic]) expect((await invite(email, "viewer")).status).toBe(201);
    source.staff[VIC] = staff("Vic", { email_verified: false });
    for (const user of [EDA, VIC]) expect(await open(user)).toBe(200);
    const all = (await people()).map(({ name, role, signIn, isInvited }) => [
      name,
      role,
      signIn,
      isInvited,
    ]);
    expect(all.toSorted()).toEqual(
      [
        ["Olive Example", "owner", false, false],
        ["Eda Example", "viewer", true, false],
        // Shopify did not verify this address, so it can belong to a different person.
        [vic, "viewer", true, true],
        ["Vic Example", "editor", false, false],
      ].toSorted(),
    );
    expect((await inShopify(EDA, "PUT", "/v1/rules/draft", { rules: [] })).status).toBe(403);
  });

  it("cannot be the only owner, and cannot remove a Shopify user", async () => {
    const { address, invite, find, change, inShopify } = await newShop();
    const guest = address("guest");
    expect((await invite(guest, "owner")).status).toBe(201);
    // The address can have a typing error, and then no person could change the store.
    expect(await change(address("olive"), { role: "viewer" })).toBe(409);
    const cookie = await signIn(guest);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const olive = await find(address("olive"));
    const path = `/v1/people/${olive?.id}`;
    expect((await send(path, { method: "DELETE", cookie, store })).status).toBe(409);
    const body = { role: "viewer" };
    expect((await send(path, { method: "PUT", body, cookie, store })).status).toBe(409);
    expect((await inShopify(OWNER, "GET", "/v1/people")).status).toBe(200);
  });

  it("keeps who invited each person, also after these people are gone", async () => {
    const { address, invite, find, people, open, inShopify } = await newShop();
    const names = ["guest", "second", "third"].map(address) as [string, string, string];
    expect((await invite(names[0], "owner")).status).toBe(201);
    let store = "";
    for (const [index, email] of names.slice(1).entries()) {
      const cookie = await signIn(names[index] as string);
      store = (await readSession(cookie)).stores[0]?.id as string;
      const body = { email, role: "owner" };
      const response = await send("/v1/people", { method: "POST", body, cookie, store });
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ ...(await find(email)), isYou: false });
    }
    const olive = (await find(address("olive")))?.id;
    const [guest, second, third] = await Promise.all(names.map(find));
    expect(guest?.invitedBy).toEqual([olive]);
    expect(second?.invitedBy).toEqual([olive, guest?.id]);
    const chain = [olive, guest?.id, second?.id];
    expect(third?.invitedBy).toEqual(chain);

    for (const person of [second, guest]) {
      expect((await inShopify(OWNER, "DELETE", `/v1/people/${person?.id}`)).status).toBe(204);
    }
    expect((await find(names[2]))?.invitedBy).toEqual(chain);
    expect(await open(EDA)).toBe(200);
    for (const person of await people()) {
      if (person.email !== names[2]) expect(person, person.name).not.toHaveProperty("invitedBy");
    }

    // An editor can read the list. A different store and an API key cannot.
    const seen = (await (await inShopify(EDA, "GET", "/v1/people")).json()) as { people: Person[] };
    expect(seen.people.find(({ email }) => email === names[2])?.invitedBy).toEqual(chain);
    const other = await newShop();
    expect(JSON.stringify(await other.people())).not.toContain(third?.id);
    const made = await inShopify(OWNER, "POST", "/v1/keys", { type: "secret", name: "Server" });
    const { key } = (await made.json()) as { key: string };
    const authorization = `Bearer ${key}`;
    const body = { email: address("other"), role: "viewer" };
    for (const request of [{}, { method: "POST", body }]) {
      expect((await send("/v1/people", { ...request, authorization })).status).toBe(403);
    }
    expect(server.log).not.toContain("@example.com");
  });

  it("keeps also who gave a higher role or the sign-in to a person from Shopify", async () => {
    const { address, invite, find, change, open, inShopify } = await newShop();
    const guest = address("guest");
    const eda = address("eda");
    for (const user of [EDA, VIC]) expect(await open(user)).toBe(200);
    expect((await invite(guest, "owner")).status).toBe(201);
    const cookie = await signIn(guest);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const as = async (cookie: string, method: string, path: string, body: object) => {
      const response = await send(path, { method, body, cookie, store });
      expect(response.status, path).toBeLessThan(300);
      return (await response.json()) as { id: string; raisedBy?: string[] };
    };
    const [olive, edaId, vic, guestId] = await Promise.all(
      ["olive", "eda", "vic", "guest"].map(async (name) => (await find(address(name)))?.id),
    );
    const raised = await as(cookie, "PUT", `/v1/people/${edaId}`, { role: "owner", signIn: true });
    expect(raised.raisedBy).toEqual([olive, guestId]);
    expect(await find(eda)).not.toHaveProperty("invitedBy");
    // A lower role gives nothing.
    await as(cookie, "PUT", `/v1/people/${vic}`, { role: "viewer" });
    expect(await find(address("vic"))).not.toHaveProperty("raisedBy");

    // All that this person makes comes from the same people.
    const ofEda = await signIn(eda);
    await as(ofEda, "POST", "/v1/people", { email: address("late"), role: "viewer" });
    await as(ofEda, "POST", "/v1/keys", { type: "secret", name: "Server" });
    await as(ofEda, "POST", "/v1/webhooks", { url: "https://example.com/" });
    expect((await inShopify(OWNER, "DELETE", `/v1/people/${guestId}`)).status).toBe(204);
    const chain = [olive, guestId, edaId];
    expect((await find(address("late")))?.invitedBy).toEqual(chain);
    const read = async (path: string) => (await inShopify(OWNER, "GET", path)).json();
    expect(await read("/v1/keys")).toMatchObject({ keys: [{ invitedBy: [olive, guestId] }] });
    expect(await read("/v1/webhooks")).toMatchObject({ webhooks: [{ ledBy: chain }] });

    // One step is not sufficient, because the other one also came from the guest.
    expect(await change(eda, { role: "viewer" })).toBe(200);
    expect((await find(eda))?.raisedBy).toEqual([olive, guestId]);
    expect(await change(eda, { signIn: false })).toBe(200);
    expect(await find(eda)).not.toHaveProperty("raisedBy");
  });

  it("has 100 people before it at most, and a key has the same limit", async () => {
    const { address, invite, find, inShopify } = await newShop();
    const guest = address("guest");
    expect((await invite(guest, "owner")).status).toBe(201);
    const setCount = (count: number) =>
      database.run(
        `update person set invited_by = array(select gen_random_uuid() from generate_series(1, ${count}))
         where email = '${guest}'`,
      );
    const cookie = await signIn(guest);
    const store = (await readSession(cookie)).stores[0]?.id as string;
    const post = (path: string, body: object) =>
      send(path, { method: "POST", body, cookie, store });
    await setCount(99);
    const last = { email: address("last"), role: "viewer" };
    expect((await post("/v1/people", last)).status).toBe(201);
    expect((await find(last.email))?.invitedBy).toHaveLength(100);

    await setCount(100);
    const late = { email: address("late"), role: "viewer" };
    const refused = await post("/v1/people", late);
    expect(refused.status).toBe(409);
    const { error } = (await refused.json()) as { error: string };
    expect(error).toMatch(/owner who came from your e-commerce platform/);
    expect(await find(late.email)).toBeUndefined();
    expect((await invite(late.email, "viewer")).status).toBe(201);

    expect((await post("/v1/keys", { type: "secret", name: "Server" })).status).toBe(201);
    const { keys } = (await (await inShopify(OWNER, "GET", "/v1/keys")).json()) as {
      keys: { invitedBy?: string[] }[];
    };
    expect(keys[0]?.invitedBy).toEqual((await find(guest))?.invitedBy);
    expect(keys[0]?.invitedBy).toHaveLength(100);
  });

  it("is only for an owner", async () => {
    const { address, open, inShopify, find, invite } = await newShop();
    expect(await open(EDA)).toBe(200);
    expect((await invite(address("guest"))).status).toBe(201);
    const guest = await find(address("guest"));
    const body = { email: address("other"), role: "viewer" };
    expect((await inShopify(EDA, "POST", "/v1/people", body)).status).toBe(403);
    expect((await inShopify(EDA, "DELETE", `/v1/people/${guest?.id}`)).status).toBe(403);
  });
});

it("stores no token, and writes no token and no address to the log", async () => {
  const { olive } = await shopWithSignIn();
  await askForLink(olive);
  const unused = await readToken(olive);
  const cookie = await signIn(olive);
  const secrets = [unused, cookie.split("=")[1] ?? ""];
  const data = await database.dump();
  for (const secret of secrets) {
    expect(secret.length).toBeGreaterThan(30);
    for (const text of [data, server.log]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(Buffer.from(secret).toString("hex"));
      expect(text).not.toContain(Buffer.from(secret, "base64url").toString("hex"));
    }
  }
  expect(server.log).not.toContain("@example.com");
});

it("keeps no address after the merchant leaves", async () => {
  const { domain, address, invite } = await newShop();
  const guest = address("leaver");
  expect((await invite(guest)).status).toBe(201);
  await signIn(guest);
  await askForLink(guest);
  await readToken(guest, 2);
  expect(await database.dump()).toContain(guest);
  await server.uninstall(domain);
  const redact = await server.sendWebhook(domain, "shop/redact", { shop_domain: domain });
  expect(redact.status).toBe(200);

  // The server deletes the store 7 days after the uninstall, and looks for it at each start.
  const file = new URL("../../packages/shopify/src/acceptance-driver.ts", import.meta.url);
  const { driver } = (await import(file.href)) as { driver: TimeDriver };
  await driver.passTime(database.url, domain, 7 * 24 * 60);
  const next = await createPrimrowServer(database.url, shopify.url);
  await next.start();
  try {
    await vi.waitUntil(async () => !(await database.dump()).includes(guest), { timeout: 5000 });
  } finally {
    await next.crash();
  }
});

it("deletes old addresses when the server starts", async () => {
  await database.run(
    `insert into session (hash, email, expires_at) values ('old', 'old@example.com', now())`,
  );
  const next = await createPrimrowServer(database.url, shopify.url);
  await next.start();
  try {
    const count = () => database.run("select count(*) from session where email like 'old@%'");
    await vi.waitUntil(async () => (await count()) === "0", { timeout: 5000 });
  } finally {
    await next.crash();
  }
});

it("does not start without the number of proxies, because all people then share one limit", async () => {
  const settings = {
    PUBLIC_URL,
    SMTP_URL: mail.url,
    EMAIL_FROM: "Primrow <primrow@example.com>",
  };
  const unsure = await createPrimrowServer(database.url, shopify.url, undefined, settings);
  await expect(unsure.start()).rejects.toThrow("TRUSTED_PROXIES: ");
  // Shoppers and people can also connect directly to the server.
  const direct = await createPrimrowServer(database.url, shopify.url, undefined, {
    ...settings,
    TRUSTED_PROXIES: "0",
  });
  await direct.start();
  await direct.crash();
});

it("does not exist without its settings", async () => {
  const plain = await createPrimrowServer(database.url, shopify.url);
  await plain.start();
  try {
    const body = JSON.stringify({ email: "a@example.com" });
    const headers = { "content-type": "application/json", origin: PUBLIC_URL };
    const answer = await fetch(`${plain.url}/auth/link`, { method: "POST", body, headers });
    expect(answer.status).toBe(404);
  } finally {
    await plain.crash();
  }
});
