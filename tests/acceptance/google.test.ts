// UMA-307: a person signs in with a Google account, without the Shopify admin.
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type FalseGoogle, type GoogleAccount, ISSUER, startFalseGoogle } from "./google-server.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

const PUBLIC_URL = "https://search.example.com";
const CALLBACK = `${PUBLIC_URL}/auth/google/callback`;
const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [],
  collections: [],
};
const SIGN_IN = {
  PUBLIC_URL,
  SMTP_URL: "smtp://127.0.0.1:1",
  EMAIL_FROM: "Primrow <primrow@example.com>",
  TRUSTED_PROXIES: "1",
};

let database: TestDatabase;
let shopify: FalseShopify;
let google: FalseGoogle;
let server: PrimrowServer;
let settings: Record<string, string>;
let domain: string;

beforeAll(async () => {
  [database, shopify, google] = await Promise.all([
    startPostgres(),
    startFalseShopify(),
    startFalseGoogle(),
  ]);
  settings = {
    ...SIGN_IN,
    GOOGLE_CLIENT_ID: google.clientId,
    GOOGLE_CLIENT_SECRET: google.clientSecret,
    FAKE_GOOGLE_URL: google.url,
  };
  server = await createPrimrowServer(database.url, shopify.url, undefined, settings);
  await server.start();
  domain = "google.myshopify.com";
  shopify.addShop(domain, STORE);
  expect((await server.openApp(domain, "1")).status).toBe(200);
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close(), google?.close()]);
  await database?.stop();
});

let client = 0;
let address: string;
beforeEach(async () => {
  google.isDown = false;
  google.isSilent = false;
  // Each test is a different person in a different network.
  address = `guest${++client}@example.com`;
  await invite(address);
});

const invite = async (email: string) => {
  const init = { method: "POST", body: JSON.stringify({ email, role: "editor" }) };
  const response = await server.asMerchant(domain, "/v1/people", init);
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
};

/** Opens an address as a browser does, but stops before the next address. */
const open = (url: string, cookie?: string) =>
  fetch(url.replace(PUBLIC_URL, server.url), {
    redirect: "manual",
    headers: { "x-forwarded-for": `10.1.0.${client}`, ...(cookie && { cookie }) },
  });
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => !/Max-Age=0/.test(cookie))
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
const locationOf = (response: Response) => response.headers.get("location") ?? "";

/** Goes to Google, and gives the address of Google and the cookie of this browser. */
async function start() {
  const response = await open(`${PUBLIC_URL}/auth/google`);
  expect(response.status).toBe(302);
  return { url: locationOf(response), cookie: cookiesOf(response) };
}
/** An account of a company that Google manages. */
const company = (email = address, changes: Partial<GoogleAccount> = {}): GoogleAccount => ({
  email,
  email_verified: true,
  hd: "example.com",
  ...changes,
});
async function signIn(account: GoogleAccount) {
  const { url, cookie } = await start();
  return open(google.select(url, account), cookie);
}
/** Gives the status of the session, and its address. */
async function sessionOf(response: Response) {
  const answer = await open(`${PUBLIC_URL}/auth/session`, cookiesOf(response));
  return [answer.status, ((await answer.json()) as { email?: string }).email];
}
const problem = (name: string) => `/#sign-in-problem=${name}`;

describe("the sign-in with Google", () => {
  it("asks Google only for the address, and signs the person in", async () => {
    const response = await open(`${PUBLIC_URL}/auth/google`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const flow = response.headers.get("set-cookie") ?? "";
    expect(flow).toMatch(/^__Host-/);
    // "Strict" does not operate, because the browser comes back from a different site.
    for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Max-Age="]) {
      expect(flow).toContain(part);
    }
    const url = new URL(locationOf(response));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: google.clientId,
      redirect_uri: CALLBACK,
      response_type: "code",
      scope: "openid email",
      prompt: "select_account",
      state: expect.stringMatching(/^[\w-]{43}$/),
      nonce: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge_method: "S256",
    });

    const back = await open(google.select(url.href, company()), cookiesOf(response));
    expect([back.status, locationOf(back)]).toEqual([302, "/"]);
    const session = back.headers.getSetCookie().find((cookie) => /_session=/.test(cookie)) ?? "";
    for (const part of ["__Host-", "HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) {
      expect(session).toContain(part);
    }
    expect(await sessionOf(back)).toEqual([200, address]);
  });

  it("has new secrets for each person", async () => {
    const urls = [await start(), await start()].map(({ url }) => new URL(url).searchParams);
    for (const name of ["state", "nonce", "code_challenge"]) {
      expect(urls[0]?.get(name), name).not.toBe(urls[1]?.get(name));
    }
  });

  it("ignores large and small letters", async () => {
    expect(await sessionOf(await signIn(company(address.toUpperCase())))).toEqual([200, address]);
  });

  it("refuses an address that no owner permits", async () => {
    const back = await signIn(company(`nobody${client}@example.com`));
    expect(locationOf(back)).toBe(problem("no-access"));
    expect((await sessionOf(back))[0]).toBe(401);
  });

  it("refuses a person who has access only in the Shopify admin", async () => {
    const response = await server.asMerchant(domain, "/v1/people");
    const { people } = (await response.json()) as { people: { email: string; isYou: boolean }[] };
    const you = people.find(({ isYou }) => isYou);
    expect(you).toMatchObject({ email: expect.stringContaining("@"), signIn: false });
    expect(locationOf(await signIn(company(you?.email)))).toBe(problem("no-access"));
  });

  it("stops when the owner removes the person", async () => {
    const email = `short${client}@example.com`;
    const id = await invite(email);
    const back = await signIn(company(email));
    expect(await sessionOf(back)).toEqual([200, email]);
    const answer = await server.asMerchant(domain, `/v1/people/${id}`, { method: "DELETE" });
    expect(answer.status).toBe(204);
    expect((await sessionOf(back))[0]).toBe(401);
    expect(locationOf(await signIn(company(email)))).toBe(problem("no-access"));
  });

  it("leaves no session when the owner removes the person at the same time", async () => {
    const { url, cookie } = await start();
    const remove = database.run(
      `delete from person where email = '${address}'; select pg_sleep(1.5)`,
    );
    await sleep(500);
    expect(locationOf(await open(google.select(url, company()), cookie))).toBe(
      problem("no-access"),
    );
    await remove;
    // A session that stays would operate again after a new invitation.
    expect(
      await database.run(`select email from session where email = '${address}'`),
    ).not.toContain(address);
  });

  it("is not for a different address that only looks the same", async () => {
    await invite(`kim${client}@example.com`);
    const back = await signIn(company(`\u212Aim${client}@example.com`));
    expect(locationOf(back)).toBe(problem("no-access"));
  });
});

// Google verifies a different address one time, and a different person can own it later. See
// https://developers.google.com/identity/sign-in/web/backend-auth
describe("the proof of an address", () => {
  it("is good for an account of Gmail", async () => {
    const email = `primrow.test.${client}@gmail.com`;
    await invite(email);
    const account = { email: email.toUpperCase(), email_verified: true };
    expect(await sessionOf(await signIn(account))).toEqual([200, email]);
  });

  it.each<[string, Partial<GoogleAccount>]>([
    ["of a different company", { hd: undefined }],
    ["with an empty company", { hd: "" }],
    ["that Google did not verify", { email_verified: false }],
    ["with a text as its proof", { email_verified: "true" as never }],
    ["without a proof", { email_verified: undefined as never }],
  ])("is not good for an address %s", async (_, changes) => {
    const back = await signIn(company(address, changes));
    expect(locationOf(back)).toBe(problem("no-proof"));
    expect((await sessionOf(back))[0]).toBe(401);
  });

  it("is not good for an address that only looks like Gmail", async () => {
    for (const host of ["gmail.com.example.com", "notgmail.com", "x.gmail.com"]) {
      const email = `guest${client}@${host}`;
      await invite(email);
      const back = await signIn({ email, email_verified: true });
      expect(locationOf(back), host).toBe(problem("no-proof"));
    }
  });
});

describe("an answer that does not belong to this browser", () => {
  it("is refused before the server asks Google", async () => {
    const [mine, other] = [await start(), await start()];
    const before = google.exchanges;
    const answer = google.select(other.url, company());
    // The name of a cookie belongs to one sign-in. The value must belong to it too.
    const [name] = other.cookie.split("=");
    const [, value] = mine.cookie.split("=");
    for (const cookie of [undefined, mine.cookie, `${name}=x`, `${name}=${value}`]) {
      const back = await open(answer, cookie);
      expect(locationOf(back), cookie).toBe(problem("failed"));
      expect((await sessionOf(back))[0]).toBe(401);
    }
    for (const [name, value] of [["state"], ["iss"], ["iss", "https://accounts.example.com"]]) {
      const wrong = new URL(answer);
      wrong.searchParams.delete(name as string);
      if (value) wrong.searchParams.set(name as string, value);
      const back = await open(wrong.href, other.cookie);
      expect(locationOf(back), `${name} ${value}`).toBe(problem("failed"));
    }
    expect(google.exchanges).toBe(before);
    // The same answer is good in its own browser.
    expect(await sessionOf(await open(answer, other.cookie))).toEqual([200, address]);
  });

  it("does not stop a sign-in in a different tab of the same browser", async () => {
    const [one, two] = [await start(), await start()];
    const both = `${one.cookie}; ${two.cookie}`;
    const first = await open(google.select(one.url, company()), both);
    expect(await sessionOf(first)).toEqual([200, address]);
    // The browser deletes the cookies that the answer deletes.
    const deleted = first.headers.getSetCookie().filter((cookie) => /Max-Age=0/.test(cookie));
    const isThere = ({ cookie }: { cookie: string }) =>
      !deleted.some((text) => text.startsWith(`${cookie.split("=")[0]}=`));
    expect([isThere(one), isThere(two)]).toEqual([false, true]);
    const second = await open(google.select(two.url, company()), two.cookie);
    expect(await sessionOf(second)).toEqual([200, address]);
  });

  it("does not fill the browser with cookies", async () => {
    // A page of a different site can start very many sign-ins in the browser of a person.
    const others = "other=1; __Host-primrow_session=mine";
    const started: string[] = [];
    let jar: string[] = [];
    let url = "";
    for (let count = 0; count < 12; count++) {
      // Safari does not send the oldest cookie first.
      const response = await open(
        `${PUBLIC_URL}/auth/google`,
        [others, ...jar.toReversed()].join("; "),
      );
      const changes = response.headers.getSetCookie();
      const deleted = changes.filter((text) => /Max-Age=0/.test(text));
      for (const text of deleted) {
        // A browser ignores a change of this cookie without these parts.
        expect(text).toMatch(/^__Host-primrow_google_[\w-]{8}=;/);
        for (const part of ["Path=/", "Secure"]) expect(text).toContain(part);
      }
      const names = deleted.map((text) => text.split("=")[0]);
      const cookie = cookiesOf(response);
      started.push(cookie);
      jar = [...jar.filter((text) => !names.includes(text.split("=")[0])), cookie];
      url = locationOf(response);
      // The time of the start tells which one is the oldest.
      await sleep(2);
    }
    expect(jar).toEqual(started.slice(-5));
    const back = await open(google.select(url, company()), jar.join("; "));
    expect(await sessionOf(back)).toEqual([200, address]);
  });

  it("does not count the cookies with a name that no server makes", async () => {
    const strange = Array.from({ length: 8 }, (_, index) => `__Host-primrow_google_a/${index}(=1`);
    const response = await open(`${PUBLIC_URL}/auth/google`, strange.join("; "));
    expect(locationOf(response)).toContain("https://accounts.google.com/");
    const back = await open(
      google.select(locationOf(response), company()),
      `${strange.join("; ")}; ${cookiesOf(response)}`,
    );
    expect(await sessionOf(back)).toEqual([200, address]);
  });

  it("is refused the second time", async () => {
    const { url, cookie } = await start();
    const answer = google.select(url, company());
    const first = await open(answer, cookie);
    expect(await sessionOf(first)).toEqual([200, address]);
    expect(first.headers.getSetCookie().join()).toMatch(/_google_[\w-]+=;[^,]*Max-Age=0/);
    expect(locationOf(await open(answer, cookie))).toBe(problem("failed"));
  });

  it.each<[string, Record<string, unknown>]>([
    ["a different nonce", { nonce: "a".repeat(43) }],
    ["no nonce", { nonce: undefined }],
    ["a different app", { aud: "other.apps.googleusercontent.com" }],
    ["a different issuer", { iss: "https://accounts.example.com" }],
    ["a time that is over", { iat: 1_700_000_000, exp: 1_700_003_600 }],
  ])("is refused with %s", async (_, claims) => {
    const back = await signIn(company(address, claims));
    expect(locationOf(back)).toBe(problem("failed"));
    expect((await sessionOf(back))[0]).toBe(401);
  });
});

describe("a problem", () => {
  it("is not an error when the person stops at Google", async () => {
    const { url, cookie } = await start();
    const state = new URL(url).searchParams.get("state");
    const answer = new URLSearchParams({ error: "access_denied", state: state ?? "", iss: ISSUER });
    const back = await open(`${CALLBACK}?${answer}`, cookie);
    expect(locationOf(back)).toBe(problem("stopped"));
  });

  it("writes no address, code or secret to the log", async () => {
    const before = server.log.length;
    const { url, cookie } = await start();
    const answer = google.select(url, company(address, { nonce: "wrong" }));
    await open(answer, cookie);
    const text = server.log.slice(before);
    expect(text).toMatch(/Google/);
    for (const secret of [
      "example.com",
      new URL(answer).searchParams.get("code") ?? "",
      new URL(url).searchParams.get("state") ?? "",
      google.clientSecret,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("of Google does not stop the server, and goes away with it", async () => {
    google.isDown = true;
    const late = await createPrimrowServer(database.url, shopify.url, undefined, settings);
    await late.start();
    const openLate = () => fetch(`${late.url}/auth/google`, { redirect: "manual" });
    expect(locationOf(await openLate())).toBe(problem("failed"));
    // The merchant can see the reason.
    expect(late.log).toMatch(/Google failed: (ECONNRESET|UND_ERR_SOCKET)/);
    google.isDown = false;
    expect(locationOf(await openLate())).toContain("https://accounts.google.com/");
    await late.crash();
  });

  it("comes in time when Google gives no answer", async () => {
    const { url, cookie } = await start();
    const late = await createPrimrowServer(database.url, shopify.url, undefined, settings);
    await late.start();
    google.isSilent = true;
    const started = performance.now();
    const answers = await Promise.all([
      open(google.select(url, company()), cookie),
      fetch(`${late.url}/auth/google`, { redirect: "manual" }),
    ]);
    expect(answers.map(locationOf)).toEqual([problem("failed"), problem("failed")]);
    expect(performance.now() - started).toBeLessThan(8000);
    await late.crash();
  });

  it("is a page, also when the server cannot start the session", async () => {
    const { url, cookie } = await start();
    const before = server.log.length;
    await database.run("alter table session rename to session_away");
    try {
      const back = await open(google.select(url, company()), cookie);
      expect([back.status, locationOf(back)]).toEqual([302, problem("failed")]);
      expect(cookiesOf(back)).toBe("");
      // The merchant must not look for the fault at Google.
      const text = server.log.slice(before);
      expect(text).toMatch(/did not start a session: 42P01/);
      expect(text).not.toMatch(/Google/);
      expect(text).not.toContain("example.com");
    } finally {
      await database.run("alter table session_away rename to session");
    }
  });

  it("is a page, also for a cookie with a name that no server makes", async () => {
    const cookie = "__Host-primrow_google_a/b(c=1.2.3";
    const back = await open(`${CALLBACK}?code=x&state=${encodeURIComponent("a/b(c")}`, cookie);
    expect([back.status, locationOf(back)]).toEqual([302, problem("failed")]);
  });

  it("comes to a client that starts very many times", async () => {
    // The browser shows the answer as a page, so the page must tell the problem.
    const places = await Promise.all(
      Array.from({ length: 60 }, async () => locationOf(await open(`${PUBLIC_URL}/auth/google`))),
    );
    expect(places.filter((place) => place === problem("busy")).length).toBeGreaterThan(20);
    // A page of a different site can cause these starts, so the person can still use a link.
    const link = await fetch(`${server.url}/auth/link`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: PUBLIC_URL,
        "x-forwarded-for": `10.1.0.${client}`,
      },
      body: JSON.stringify({ email: address }),
    });
    expect(link.status).toBe(202);
  });
});

describe("the settings", () => {
  const read = async (path: string, url = server.url) => {
    const response = await fetch(url + path, { redirect: "manual" });
    return [response.status, await response.json().catch(() => undefined)];
  };

  it("tell the page if the server has the sign-in with Google", async () => {
    expect(await read("/auth/methods")).toEqual([200, { email: true, google: true }]);
    const plain = await createPrimrowServer(database.url, shopify.url, undefined, SIGN_IN);
    await plain.start();
    expect(await read("/auth/methods", plain.url)).toEqual([200, { email: true, google: false }]);
    expect((await read("/auth/google", plain.url))[0]).toBe(404);
    expect((await read("/auth/google/callback", plain.url))[0]).toBe(404);
    await plain.crash();
  });
});
