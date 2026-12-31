// UMA-307: the pages for the sign-in and for the people, in a real browser.
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { driver as shopifyDriver } from "../../packages/shopify/src/acceptance-driver.ts";
import { buildPages, clickAsSafari, startBrowser } from "./browser.ts";
import { type FalseGoogle, startFalseGoogle } from "./google-server.ts";
import { type MailServer, startMailServer } from "./mail-server.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [],
  collections: [],
};
const [OLIVE, EDA, VIC] = ["1", "2", "3"];
const WAIT = { timeout: 5000 };

let database: TestDatabase;
let shopify: FalseShopify;
let mail: MailServer;
let google: FalseGoogle;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  // On a computer without Chrome, this fails before the others make folders and containers.
  browser = await startBrowser();
  [database, shopify, mail, google, pages] = await Promise.all([
    startPostgres(),
    startFalseShopify(),
    startMailServer(),
    startFalseGoogle(),
    buildPages(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, undefined, (url) => ({
    PUBLIC_URL: url,
    SMTP_URL: mail.url,
    TRUSTED_PROXIES: "1",
    EMAIL_FROM: "Primrow <primrow@example.com>",
    ADMIN_DIR: pages.folder,
    GOOGLE_CLIENT_ID: google.clientId,
    GOOGLE_CLIENT_SECRET: google.clientSecret,
    FAKE_GOOGLE_URL: google.url,
  }));
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([browser?.close(), server?.crash()]);
  await Promise.all([shopify?.close(), mail?.close(), google?.close()]);
  await Promise.all([database?.stop(), pages?.remove()]);
});

let context: BrowserContext;
let page: Page;
let errors: string[];
let client = 0;
beforeEach(async () => {
  // Each test comes from its own network, because the server limits the sign-ins of one client.
  const headers = { "x-forwarded-for": `10.2.0.${++client}` };
  context = await browser.newContext({ extraHTTPHeaders: headers });
  // The page opens with the view that the person used last. These tests are about the people.
  await context.addInitScript(() => {
    if (location.protocol === "http:") localStorage.setItem("primrow-view", "people");
  });
  // This server has no search engine, and the page tells it on each view.
  await context.route("**/readyz", (route) =>
    route.fulfill({ json: { ready: true, dependencies: { database: "up", search: "up" } } }),
  );
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

/** A shop with an owner (Olive), an editor (Eda) and a viewer (Vic). */
async function newShop() {
  const number = ++shops;
  const domain = `pages-${number}.myshopify.com`;
  const address = (name: string) => `${name}${number}@example.com`;
  const source = shopify.addShop(domain, STORE);
  const people = { [OLIVE]: "Olive", [EDA]: "Eda", [VIC]: "Vic" };
  for (const [id, name] of Object.entries(people)) {
    source.staff[id] = {
      first_name: name,
      last_name: "Example",
      email: address(name.toLowerCase()),
      email_verified: true,
      account_owner: id === OLIVE,
    };
    expect((await server.openApp(domain, id)).status).toBe(200);
  }
  const ask = (method: string, path: string, body?: object, user = OLIVE) =>
    server.asMerchant(domain, path, { method, ...(body && { body: JSON.stringify(body) }) }, user);
  const list = async () =>
    ((await (await ask("GET", "/v1/people")).json()) as { people: Record<string, unknown>[] })
      .people;
  const find = async (name: string) =>
    (await list()).find(({ email }) => email === address(name.toLowerCase()));
  const change = async (name: string, changes: object) => {
    const { id } = (await find(name)) ?? {};
    expect((await ask("PUT", `/v1/people/${id}`, changes)).status).toBe(200);
  };
  await change("Vic", { role: "viewer" });
  const invite = async (email: string, role: string) =>
    expect((await ask("POST", "/v1/people", { email, role })).status).toBe(201);
  return { domain, address, source, ask, find, change, invite };
}

/** Opens the app as the Shopify admin does. A false App Bridge replaces the script of Shopify. */
async function openInShopify(shop: string, user: string) {
  await page.exposeFunction("newIdToken", () => server.idToken(shop, user));
  await page.route("https://cdn.shopify.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "window.shopify = { idToken: () => window.newIdToken() };",
    }),
  );
  await page.goto(`${server.url}/?id_token=${server.idToken(shop, user)}`);
  await section("People").getByRole("table").waitFor();
}

const section = (name: string) => page.getByRole("region", { name });
const button = (name: string | RegExp) => page.getByRole("button", { name });
const row = (name: string) => section("People").getByRole("row").filter({ hasText: name });
const keyRow = (name: string) =>
  section("API keys")
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`^${name} \\(`) });
/** What the page told after the last change of the people. */
const message = () => section("People").getByRole("status").textContent();
async function createKey(name: string, type: "public" | "secret") {
  await section("API keys").getByLabel("Name").fill(name);
  await section("API keys").getByLabel("Type").selectOption(type);
  await button("Create key").click();
  await keyRow(name).waitFor();
  if (type === "secret") await button("I saved the key").click();
}
/** Comes after each removal and each end of a sign-in, also when no key and no person is left. */
const EXAMINE = " Examine also the role and the sign-in of each other person in the list.";
async function deleteKey(name: string) {
  await button(`Delete “${name}”`).click();
  await button(`Confirm: delete “${name}”`).click();
}
/** Waits for a text that a screen reader also tells. */
const told = (role: "alert" | "status", text: string | RegExp) =>
  page.getByRole(role).filter({ hasText: text }).waitFor();

/** The page tells that it saved, and then it reads the list again. A button stays until the end. */
const gone = (locator: Locator) => vi.waitUntil(async () => (await locator.count()) === 0, WAIT);

async function askForLink(email: string) {
  const count = mail.mails.length;
  await page.getByLabel("Email").fill(email);
  await button("Send the link").click();
  await told("status", "15 minutes");
  await vi.waitUntil(() => mail.mails.length > count, WAIT);
  return /http:\S+#sign-in=[\w-]+/.exec(mail.mails.at(-1)?.text ?? "")?.[0] ?? "no link";
}

/** Holds the key, as a person does for a moment too long. */
async function holdEnter(name: string | RegExp) {
  await button(name).focus();
  for (let repeats = 0; repeats < 3; repeats++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.waitForTimeout(300);
}

async function signIn(email: string) {
  await page.goto(server.url);
  const link = await askForLink(email);
  await page.goto(link);
  // The same address with a different part after "#" does not load the page again.
  await button("Sign in").click();
  await button("Sign out").waitFor();
}

/**
 * The page of an owner reads the webhooks and the state of the store last, after it shows the people.
 * When the person loses the access before that, such a read gets a refusal, and the page changes
 * without an action of the test.
 */
const lastRead = () =>
  Promise.all(["webhooks", "store"].map((path) => page.waitForResponse(`**/v1/${path}`)));

/** The logo in the title of the page. */
const logo = () => page.getByRole("heading", { level: 1, name: "Primrow" }).locator("img");

it("shows the logo outside of Shopify, but only the name in the Shopify admin", async () => {
  await page.goto(server.url);
  await button("Send the link").waitFor();
  expect(await logo().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const icon = await page.locator("link[rel=icon]").getAttribute("href");
  const answer = await fetch(new URL(icon ?? "", page.url()));
  expect(answer.headers.get("content-type")).toContain("image/svg+xml");

  const { domain } = await newShop();
  await openInShopify(domain, OLIVE);
  await page.getByRole("heading", { level: 1, name: "Primrow" }).waitFor();
  expect(await logo().count()).toBe(0);
});

it("tells only a problem of the system, and what it means for the shop", async () => {
  const problems = () => page.getByRole("alert").allTextContents();
  const waitForProblems = (...expected: RegExp[]) =>
    vi.waitFor(
      async () =>
        expect(await problems()).toEqual(expected.map((text) => expect.stringMatching(text))),
      WAIT,
    );
  const noResults = /^The search engine .* Shoppers get no results from Primrow now\./;
  // This server has a database, but no search engine.
  await context.unroute("**/readyz");
  await page.goto(server.url);
  await waitForProblems(noResults);

  let state = { database: "up", search: "up" };
  await page.route("**/readyz", (route) => {
    const ready = Object.values(state).every((one) => one === "up");
    return route.fulfill({ status: ready ? 200 : 503, json: { ready, dependencies: state } });
  });
  const isRead = page.waitForResponse("**/readyz");
  await page.reload();
  await isRead;
  await button("Send the link").waitFor();
  expect(await problems()).toEqual([]);
  expect(await page.getByText(/database|search engine|system/i).count()).toBe(0);

  state = { database: "down", search: "up" };
  await page.reload();
  await waitForProblems(/^The database .* cannot save .* Shoppers can search for one hour at most/);
  // The search cannot continue without its engine.
  state = { database: "down", search: "down" };
  await page.reload();
  await waitForProblems(noResults, /^The database .* cannot save (?!.*one hour)/);

  await page.unroute("**/readyz");
  await page.route("**/readyz", (route) => route.abort());
  await page.reload();
  await waitForProblems(/^The server does not answer\. .* products of Shopify/);
});

it("tells the merchant that the operator stopped Primrow for the store", async () => {
  const { domain } = await newShop();
  const id = await shopifyDriver.findStoreId(database.url, domain);
  expect((await server.switchStore("stop", id)).code).toBe(0);
  await openInShopify(domain, VIC);
  await told(
    "alert",
    /Primrow is stopped for your store.*no products from Primrow.*An owner or an editor can/,
  );

  expect((await server.switchStore("start", id)).code).toBe(0);
  const isRead = page.waitForResponse("**/v1/store");
  await page.reload();
  await isRead;
  await section("People").getByRole("table").waitFor();
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("takes the message about a problem away when the problem is gone, and then asks no more", async () => {
  const problems = page.getByRole("alert");
  await page.clock.install();
  let requests = 0;
  let search = "down";
  await page.route("**/readyz", (route) => {
    requests++;
    return route.fulfill({ json: { dependencies: { database: "up", search } } });
  });
  await page.goto(server.url);
  await problems.filter({ hasText: "The search engine" }).waitFor();
  await page.clock.fastForward(30_000);
  await vi.waitFor(() => expect(requests).toBe(2), WAIT);
  await problems.filter({ hasText: "The search engine" }).waitFor();
  search = "up";
  // The page must have the second answer before it can wait again.
  await vi.waitFor(async () => {
    await page.clock.fastForward(30_000);
    expect(await problems.count()).toBe(0);
  }, WAIT);
  // A page can stay open all day.
  const asked = requests;
  for (let times = 0; times < 5; times++) await page.clock.fastForward(60_000);
  await button("Send the link").waitFor();
  expect(requests).toBe(asked);
});

it("tells that the server does not answer also when the answer never comes", async () => {
  await page.route("**/readyz", () => {});
  await page.goto(server.url);
  const told = page.getByRole("alert").filter({ hasText: "The server does not answer." });
  await told.waitFor({ timeout: 15_000 });
}, 30_000);

describe("the sign-in page", () => {
  it("signs a person in with the link of the email, and out again", async () => {
    const { domain, address, change } = await newShop();
    await change("Olive", { signIn: true });
    const hosts = new Set<string>();
    page.on("request", (request) => hosts.add(new URL(request.url()).origin));

    await page.goto(server.url);
    const link = await askForLink(address("olive"));
    await page.goto(link);
    await button("Sign in").waitFor();
    // A copy of the address and the "back" button must not contain the token.
    expect(page.url()).toBe(`${server.url}/`);
    await button("Sign in").click();
    await page.getByText(domain).first().waitFor();
    await row("Olive Example").waitFor();

    await page.reload();
    await row("Olive Example").waitFor();
    await button("Sign out").click();
    await button("Send the link").waitFor();
    await page.reload();
    await button("Send the link").waitFor();
    // A script of a different company could read the token.
    expect([...hosts]).toEqual([server.url]);
  });

  it("operates by keyboard only", async () => {
    const { address, change, find } = await newShop();
    await change("Olive", { signIn: true });
    await page.goto(server.url);
    await button("Send the link").waitFor();
    await page.keyboard.type(address("olive"));
    await page.keyboard.press("Enter");
    const received = () => mail.mails.at(-1);
    await vi.waitUntil(() => received()?.to.includes(address("olive")), WAIT);
    await page.goto(/http:\S+#sign-in=[\w-]+/.exec(received()?.text ?? "")?.[0] ?? "");
    await button("Sign in").waitFor();
    await page.keyboard.press("Enter");
    await row("Olive Example").waitFor();
    const focused = () => page.evaluate(() => document.activeElement?.textContent);
    // The "Sign in" button goes away. The next key must not sign the person out.
    expect(await focused()).toBe(address("olive"));
    await page.keyboard.press("Enter");
    await page.getByLabel("Eda Example can sign in without Shopify").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await told("status", "Eda Example");
    expect(await find("Eda")).toMatchObject({ signIn: true });
    expect(await focused()).toBe("People");
  });

  it("signs a person in with Google, and tells a problem", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    // Does what the person does on the page of Google. The browser must not open the real page.
    let hd: string | undefined;
    await page.route("**/auth/google", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const account = { email: address("olive"), email_verified: true, hd };
      const location = google.select(response.headers().location ?? "", account);
      return route.fulfill({ response, headers: { ...response.headers(), location } });
    });
    await page.goto(server.url);
    await page.getByRole("link", { name: "Continue with Google" }).click();
    await told("alert", "Google cannot prove");
    expect(page.url()).toBe(`${server.url}/`);
    // The message is for one time.
    await page.reload();
    await button("Send the link").waitFor();
    expect(await page.getByRole("alert").count()).toBe(0);

    // The next try starts without the old message.
    await page.getByRole("link", { name: "Continue with Google" }).click();
    await told("alert", "Google cannot prove");
    await askForLink(address("olive"));
    expect(await page.getByRole("alert").count()).toBe(0);
    await page.goto(`${server.url}/#sign-in-problem=busy`);
    await told("alert", "Wait");

    hd = "example.com";
    await page.getByRole("link", { name: "Continue with Google" }).click();
    await row("Olive Example").waitFor();
    expect(page.url()).toBe(`${server.url}/`);
  });

  it("has no button for Google on a server without its settings", async () => {
    await page.route("**/auth/methods", (route) =>
      route.fulfill({ json: { email: true, google: false } }),
    );
    const answer = page.waitForResponse("**/auth/methods");
    await page.goto(server.url);
    await (await answer).finished();
    await button("Send the link").waitFor();
    await page.waitForTimeout(200);
    expect(await page.getByRole("link").count()).toBe(0);
  });

  it("does not use the link before the person selects the button", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    await page.goto(server.url);
    const link = await askForLink(address("olive"));
    // Programs that examine an email open its links.
    const other = await (await browser.newContext()).newPage();
    await other.goto(link);
    await other.getByRole("button", { name: "Sign in" }).waitFor();
    await other.context().close();
    await page.goto(link);
    await button("Sign in").click();
    await button("Sign out").waitFor();
  });

  it("tells that a link is used, and offers a new one", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    await page.goto(server.url);
    const link = await askForLink(address("olive"));
    await page.goto(link);
    await button("Sign in").click();
    await button("Sign out").click();
    await button("Send the link").waitFor();
    await page.goto(link);
    await button("Sign in").click();
    await told("alert", /used or too old/);
    await askForLink(address("olive"));
  });

  it("offers a new link also when the server is slow", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    await page.goto(server.url);
    const link = await askForLink(address("olive"));
    await page.goto(link);
    await button("Sign in").click();
    await button("Sign out").click();
    await button("Send the link").waitFor();
    await page.goto("about:blank");
    let isFirst = true;
    await page.route("**/auth/session", async (route) => {
      if (route.request().method() === "GET" && isFirst) {
        isFirst = false;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      await route.continue();
    });
    await page.goto(link);
    await button("Sign in").click();
    await told("alert", /used or too old/);
    await button("Send the link").waitFor();
  });

  it("offers a new link also when the server gives no answer after a refusal", async () => {
    await page.goto(server.url);
    await button("Send the link").waitFor();
    await page.route("**/auth/session", (route) =>
      route.request().method() === "GET" ? route.abort() : route.continue(),
    );
    await page.goto(`${server.url}/#sign-in=${"a".repeat(43)}`);
    await button("Sign in").click();
    await told("alert", "The server does not answer");
    await button("Send the link").waitFor();
  });

  it("shows the session of a good link when the refusal of an older link comes late", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    await page.goto(server.url);
    const good = await askForLink(address("olive"));
    const late = Promise.withResolvers<void>();
    let isFirst = true;
    await page.route("**/auth/session", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const wait = isFirst ? late.promise : new Promise((resolve) => setTimeout(resolve, 500));
      isFirst = false;
      await wait;
      await route.continue();
    });
    const signedIn = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.status() === 200,
    );
    await page.goto(`${server.url}/#sign-in=${"a".repeat(43)}`);
    await button("Sign in").click();
    await page.goto(good);
    await button("Sign in").click();
    late.resolve();
    await signedIn;
    await button("Sign out").waitFor();
    await page.waitForTimeout(200);
    expect(await button("Sign out").count()).toBe(1);
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("tells that a link is used also when the old session ended", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    const isRead = lastRead();
    await signIn(address("olive"));
    await row("Olive Example").waitFor();
    await isRead;
    await context.clearCookies();
    await page.route("**/auth/session", async (route) => {
      if (route.request().method() === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      await route.continue();
    });
    await page.goto(`${server.url}/#sign-in=${"a".repeat(43)}`);
    await button("Sign in").click();
    await button("Send the link").waitFor();
    await told("alert", /used or too old/);
  });

  it("forgets an old error when the person signs out", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    await page.goto(server.url);
    const link = await askForLink(address("olive"));
    await page.goto(link);
    await button("Sign in").click();
    await button("Sign out").waitFor();
    await page.goto(link);
    await button("Sign in").click();
    await told("alert", /used or too old/);
    await button("Sign out").click();
    await button("Send the link").waitFor();
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("shows the person of the newest link", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    await change("Vic", { signIn: true });
    await signIn(address("olive"));
    await button("Invite").waitFor();
    const { url } = server;
    await fetch(`${url}/auth/link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url },
      body: JSON.stringify({ email: address("vic") }),
    });
    const newest = () => mail.mails.at(-1);
    await vi.waitUntil(() => newest()?.to.includes(address("vic")), WAIT);
    await page.goto(/http:\S+#sign-in=[\w-]+/.exec(newest()?.text ?? "")?.[0] ?? "");
    await button("Sign in").click();
    await row("Vic Example").getByText("You").waitFor();
    expect(await button("Invite").count()).toBe(0);
  });

  it("keeps a new session when an old answer comes late", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    await page.goto(server.url);
    const link = await askForLink(address("olive"));
    await page.goto("about:blank");
    let isFirst = true;
    let late: Promise<void> | undefined;
    await page.route("**/auth/session", async (route) => {
      if (route.request().method() !== "GET" || !isFirst) return route.continue();
      isFirst = false;
      const response = await route.fetch();
      late = new Promise((resolve) => setTimeout(resolve, 1000)).then(() =>
        route.fulfill({ response }),
      );
    });
    await page.goto(link);
    await button("Sign in").click();
    await button("Sign out").waitFor();
    await vi.waitUntil(() => late !== undefined, WAIT);
    await late;
    await page.waitForTimeout(200);
    expect(await button("Sign out").count()).toBe(1);
  });

  it("tells it when a different program answers in place of the server", async () => {
    await page.route("**/auth/session", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><p>Hello" }),
    );
    await page.goto(server.url);
    await told("alert", "The server gave no answer");
  });

  it("lets a person with many stores select one", async () => {
    const [one, two] = [await newShop(), await newShop()];
    const agency = `agency${shops}@example.com`;
    await one.invite(agency, "owner");
    await two.invite(agency, "viewer");
    for (const { ask, domain } of [one, two]) {
      expect((await ask("POST", "/v1/keys", { type: "public", name: domain })).status).toBe(201);
    }
    await signIn(agency);
    const select = page.getByRole("combobox", { name: "Store" });
    for (const { domain } of [two, one]) {
      await select.selectOption({ label: domain });
      await section("API keys").getByRole("listitem").filter({ hasText: domain }).waitFor();
      expect(await section("API keys").getByRole("listitem").count()).toBe(1);
      expect(await button("Create key").count()).toBe(domain === one.domain ? 1 : 0);
    }
    const keyOf = (domain: string) =>
      section("API keys").getByRole("listitem").filter({ hasText: domain });
    // The browser remembers the last store, also when it is not the first one of the list.
    for (const { domain } of [two, one]) {
      await select.selectOption({ label: domain });
      await page.reload();
      await keyOf(domain).waitFor();
    }

    // A secret key of one store must not stay on the page of a different store.
    await section("API keys").getByLabel("Name").fill("Server");
    await section("API keys").getByRole("combobox", { name: "Type" }).selectOption("secret");
    await button("Create key").click();
    await button("I saved the key").waitFor();
    await select.selectOption({ label: two.domain });
    await keyOf(two.domain).waitFor();
    expect(await button("I saved the key").count()).toBe(0);
  });

  it("opens also when the first answer about the session is a failure", async () => {
    const { address, change } = await newShop();
    await change("Eda", { signIn: true });
    await signIn(address("eda"));
    await row("Eda Example").waitFor();
    // The server gives this answer when the database is slow.
    await page.route(
      "**/auth/session",
      (route) => route.fulfill({ status: 500, json: { error: "The server has a problem." } }),
      { times: 1 },
    );
    await page.reload();
    await row("Eda Example").waitFor();
  });

  it("goes back to the sign-in after an owner stops the access", async () => {
    const { address, change } = await newShop();
    await change("Eda", { signIn: true });
    await signIn(address("eda"));
    await row("Eda Example").waitFor();
    await change("Eda", { signIn: false });
    await page.reload();
    await button("Send the link").waitFor();
    expect(await section("API keys").count()).toBe(0);
  });

  it("tells that the merchant removed the app, and signs in again when the app is back", async () => {
    const { domain, address, change } = await newShop();
    await change("Olive", { signIn: true });
    const isRead = lastRead();
    await signIn(address("olive"));
    await row("Olive Example").waitFor();
    await isRead;
    expect((await server.uninstall(domain)).status).toBe(200);

    // The page is still open.
    await section("API keys").getByLabel("Name").fill("Storefront");
    await button("Create key").click();
    await told("alert", /removed .*open Primrow/i);
    await page.reload();
    await told("alert", /removed .*open Primrow/i);
    // The person can have a different address for a different store.
    await button("Send the link").waitFor();
    expect(await section("People").count()).toBe(0);

    expect((await server.openApp(domain)).status).toBe(200);
    await page.reload();
    await row("Olive Example").waitFor();
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("goes back to the sign-in when the session ends", async () => {
    const { address, change } = await newShop();
    await change("Olive", { signIn: true });
    const isRead = lastRead();
    await signIn(address("olive"));
    await row("Olive Example").waitFor();
    await isRead;
    await context.clearCookies();
    await section("API keys").getByLabel("Name").fill("Storefront");
    await button("Create key").click();
    await button("Send the link").waitFor();
  });

  it("does not exist on a server without its settings", async () => {
    const plain = await createPrimrowServer(database.url, shopify.url, undefined, {
      ADMIN_DIR: pages.folder,
    });
    await plain.start();
    try {
      await page.goto(plain.url);
      await page.getByText("Open Primrow in the Shopify admin").waitFor();
      expect(await button("Send the link").count()).toBe(0);
    } finally {
      await plain.crash();
    }
  });
});

describe("the people", () => {
  it("get a role and the sign-in from an owner", async () => {
    const { domain, find } = await newShop();
    await openInShopify(domain, OLIVE);
    await row("Olive Example").getByText("You").waitFor();
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await page.getByLabel("Eda Example can sign in without Shopify").check();
    expect(await find("Eda"), "before the person saves").toMatchObject({ role: "editor" });
    await button("Save Eda Example").click();
    await told("status", "Eda Example");
    expect(await find("Eda")).toMatchObject({ role: "viewer", signIn: true });
    await gone(button("Save Eda Example"));
  });

  it("keep a change that a different owner made after this page came", async () => {
    const { domain, change, find } = await newShop();
    await change("Eda", { signIn: true });
    await openInShopify(domain, OLIVE);
    await change("Eda", { signIn: false });
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await button("Save Eda Example").click();
    await told("status", "Eda Example");
    expect(await find("Eda")).toMatchObject({ role: "viewer", signIn: false });

    await change("Vic", { role: "editor" });
    await page.getByLabel("Vic Example can sign in without Shopify").check();
    await button("Save Vic Example").click();
    await told("status", "Vic Example");
    expect(await find("Vic")).toMatchObject({ role: "editor", signIn: true });
  });

  it("do not send a value that the owner changed and then changed back", async () => {
    const { domain, change, find } = await newShop();
    await change("Eda", { signIn: true });
    await openInShopify(domain, OLIVE);
    const box = page.getByLabel("Eda Example can sign in without Shopify");
    await box.uncheck();
    await box.check();
    expect(await button(/^Save/).count()).toBe(0);
    await change("Eda", { signIn: false });
    // The save of a different person brings the new list.
    await page.getByLabel("Role of Vic Example").selectOption("editor");
    await button("Save Vic Example").click();
    await vi.waitUntil(async () => !(await box.isChecked()), WAIT);
    await gone(button(/^Save/));
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await button("Save Eda Example").click();
    await told("status", "Eda Example");
    expect(await find("Eda")).toMatchObject({ role: "viewer", signIn: false });
  });

  it("forget a change that a different owner also made", async () => {
    const { domain, change } = await newShop();
    await openInShopify(domain, OLIVE);
    const saveVic = async (role: string) => {
      const field = page.getByLabel("Role of Vic Example");
      await field.selectOption(role);
      await button("Save Vic Example").click();
      await told("status", "Vic Example");
      await vi.waitUntil(() => field.isEnabled(), WAIT);
    };
    const box = page.getByLabel("Eda Example can sign in without Shopify");
    await box.check();
    await change("Eda", { signIn: true });
    await saveVic("editor");
    await change("Eda", { signIn: false });
    await saveVic("viewer");
    expect(await box.isChecked()).toBe(false);
    expect(await button("Save Eda Example").count()).toBe(0);
  });

  it("show the new state after a refusal", async () => {
    const { domain, change } = await newShop();
    await change("Eda", { role: "owner" });
    const isRead = lastRead();
    await openInShopify(domain, EDA);
    await page.getByLabel("Role of Vic Example").selectOption("editor");
    await isRead;
    await change("Eda", { role: "viewer" });
    await button("Save Vic Example").click();
    await told("alert", "Your role does not permit this");
    await vi.waitUntil(async () => (await page.getByRole("combobox").count()) === 0, WAIT);
    expect(await button("Create key").count()).toBe(0);
    // The page must not show a value that it did not save.
    expect(await row("Vic Example").getByRole("cell").first().textContent()).toBe("viewer");
  });

  it("tell a saved change also when the page cannot read the list again", async () => {
    const { domain, address, find } = await newShop();
    await openInShopify(domain, OLIVE);
    await page.route("**/v1/people", (route) =>
      route.request().method() === "GET" ? route.abort() : route.continue(),
    );
    await section("People").getByLabel("Email").fill(address("guest"));
    await button("Invite").click();
    await told("status", address("guest"));
    await told("alert", "Load this page again");
    expect(await find("guest")).toBeDefined();
  });

  it("stay as they are when the server refuses a change", async () => {
    const { domain, find } = await newShop();
    await openInShopify(domain, OLIVE);
    await page.getByLabel("Role of Olive Example").selectOption("viewer");
    await button("Save Olive Example").click();
    await told("alert", "must keep one owner");
    expect(await find("Olive")).toMatchObject({ role: "owner" });
    // The person sees the error also when the row is far down.
    expect(await page.evaluate(() => document.activeElement?.role)).toBe("alert");
    await button("Undo").click();
    const role = page.getByLabel("Role of Olive Example");
    expect(await role.inputValue()).toBe("owner");
    expect(await role.evaluate((field) => field === document.activeElement)).toBe(true);
  });

  it("wait for the answer before the next change", async () => {
    const { domain } = await newShop();
    await openInShopify(domain, OLIVE);
    const answer = Promise.withResolvers<void>();
    await page.route("**/v1/people/*", async (route) => {
      await answer.promise;
      await route.continue();
    });
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await button("Save Eda Example").click();
    // A selection at this time would disappear with the answer.
    const vic = page.getByLabel("Role of Vic Example");
    expect(await vic.isDisabled()).toBe(true);
    expect(await page.getByLabel("Vic Example can sign in without Shopify").isDisabled()).toBe(
      true,
    );
    expect(await button("Undo Eda Example").isDisabled(), "too late to undo").toBe(true);
    answer.resolve();
    await told("status", "Eda Example");
    await vi.waitUntil(() => vic.isEnabled(), WAIT);
  });

  it("show the buttons for a change on a phone, and tell when the server does not answer", async () => {
    const { domain, find } = await newShop();
    await page.setViewportSize({ width: 320, height: 640 });
    await openInShopify(domain, OLIVE);
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    const box = await button("Save Eda Example").boundingBox();
    expect(box && box.x + box.width).toBeLessThan(320);
    await page.route("**/v1/**", (route) => route.abort());
    await button("Save Eda Example").click();
    await told("alert", "The server does not answer");
    expect(await find("Eda")).toMatchObject({ role: "editor" });
  });

  it("come by an invitation, and an owner removes it with a second click", async () => {
    const { domain, address, find } = await newShop();
    await openInShopify(domain, OLIVE);
    await section("People").getByLabel("Email").fill(address("guest"));
    await section("People")
      .getByRole("combobox", { name: "Role", exact: true })
      .selectOption("viewer");
    await button("Invite").click();
    // Primrow sends no email to them.
    await told("status", server.url);
    await row(address("guest")).getByText("Invited", { exact: true }).waitFor();
    expect(await find("guest")).toMatchObject({ role: "viewer", isInvited: true });

    // The second click of a double click is not a decision.
    await button(`Remove ${address("guest")}`).dblclick();
    await page.waitForTimeout(300);
    expect(await find("guest")).toBeDefined();
    await section("People").getByLabel("Email").focus();
    await holdEnter(`Remove ${address("guest")}`);
    expect(await find("guest")).toBeDefined();
    await button(`Confirm: remove ${address("guest")}`).click();
    await vi.waitUntil(async () => (await row(address("guest")).count()) === 0, WAIT);
    expect(await find("guest")).toBeUndefined();
    expect(await button(/^Remove/).count(), "a Shopify user").toBe(0);
  });

  it("forgets the first click on Remove when the person goes away from it, also in Safari", async () => {
    const { domain, address, find } = await newShop();
    await clickAsSafari(page);
    await openInShopify(domain, OLIVE);
    const email = section("People").getByLabel("Email");
    await email.fill(address("guest"));
    await button("Invite").click();
    await button(`Remove ${address("guest")}`).click();
    await button(`Confirm: remove ${address("guest")}`).waitFor();
    await email.click();
    await vi.waitFor(
      async () => expect(await button(`Confirm: remove ${address("guest")}`).count()).toBe(0),
      WAIT,
    );

    await button(`Remove ${address("guest")}`).click();
    await button(`Confirm: remove ${address("guest")}`).click();
    await vi.waitUntil(async () => (await row(address("guest")).count()) === 0, WAIT);
    expect(await find("guest")).toBeUndefined();
  });

  it("come by an invitation also while the page reads the list after the one before", async () => {
    const { domain, address, find } = await newShop();
    await openInShopify(domain, OLIVE);
    let release = () => {};
    const isReleased = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/v1/people", async (route) => {
      if (route.request().method() === "GET") await isReleased;
      await route.continue();
    });
    const email = section("People").getByLabel("Email");
    await email.fill(address("first"));
    await button("Invite").click();
    await told("status", `${address("first")} can now sign in`);
    await email.fill(address("second"));
    release();
    await button("Invite").click();
    await told("status", `${address("second")} can now sign in`);
    expect(await find("second")).toBeDefined();
  });

  it("leave their API keys behind, and the page tells the owner which ones", async () => {
    const { domain, address, invite, ask, find } = await newShop();
    const guest = address("guest");
    await invite(guest, "owner");
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Shop" })).status).toBe(201);
    await signIn(guest);
    await section("API keys").getByLabel("Name").fill("Server");
    await section("API keys").getByLabel("Type").selectOption("secret");
    await button("Create key").click();
    await keyRow("Server").getByText(`made by ${guest}`).waitFor();
    const secret = await page.getByLabel("Secret key “Server”").inputValue();

    await openInShopify(domain, OLIVE);
    await keyRow("Shop").getByText("made by Olive Example").waitFor();
    await keyRow("Server").getByText(`made by ${guest}`).waitFor();
    await button(`Remove ${guest}`).click();
    await button(`Confirm: remove ${guest}`).click();
    await told("status", "still operate");
    const text = await section("People").getByRole("status").textContent();
    expect(text).toContain(`${guest} has no access now.`);
    expect(text).toContain("“Server” (secret)");
    expect(text, "a key of a different person").not.toContain("Shop");
    await keyRow("Server").getByText("made by a person without access now").waitFor();
    expect(await find("guest")).toBeUndefined();
    const headers = { authorization: `Bearer ${secret}` };
    const answer = await fetch(`${server.url}/v1/keys`, { headers });
    expect(answer.status, "a website can use the key").toBe(200);
  });

  const webhookRow = (host: string) =>
    section("Webhooks").getByRole("listitem").filter({ hasText: host });
  const hasFocus = (locator: Locator) =>
    vi.waitUntil(() => locator.evaluate((element) => element === document.activeElement), WAIT);

  it("leave their webhooks behind, and the page tells the owner which ones", async () => {
    const { domain, address, invite, ask, change } = await newShop();
    const guest = address("guest");
    await invite(guest, "owner");
    const answer = page.waitForResponse("**/v1/webhooks");
    await signIn(guest);
    await answer;
    await section("API keys").getByRole("heading").waitFor();
    expect(await section("Webhooks").count(), "a part that most shops do not need").toBe(0);

    const add = async (host: string, send: (body: object) => Promise<Response>) =>
      expect((await send({ url: `https://${host}/primrow?token=abc` })).status).toBe(201);
    await add("own.example.com", (body) => ask("POST", "/v1/webhooks", body));
    await section("API keys").getByLabel("Name").fill("Server");
    await section("API keys").getByLabel("Type").selectOption("secret");
    await button("Create key").click();
    const secret = await page.getByLabel("Secret key “Server”").inputValue();
    await add("key.example.com", (body) =>
      fetch(`${server.url}/v1/webhooks`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

    await openInShopify(domain, OLIVE);
    await webhookRow("own.example.com").getByText("made by Olive Example").waitFor();
    await webhookRow("key.example.com").getByText("made by the key “Server”").waitFor();
    await button(`Remove ${guest}`).click();
    await button(`Confirm: remove ${guest}`).click();
    await told("status", /webhooks .* continue .*: “https:\/\/key\.example\.com\/primrow”/);
    expect(await message(), "a webhook of a different person").not.toContain("own.example.com");
    // The webhook does not go away with its key.
    await deleteKey("Server");
    await webhookRow("key.example.com").getByText("made by a deleted key").waitFor();
    await vi.waitFor(async () => expect(await message()).not.toContain("API keys that"), WAIT);
    expect(await message()).toContain("key.example.com");

    await button(/^Delete the webhook .*key\.example\.com/).click();
    await button("Keep it").click();
    await hasFocus(button(/^Delete the webhook .*key\.example\.com/));
    await page.keyboard.press("Enter");
    await button(/^Confirm: delete the webhook .*key\.example\.com/).click();
    await gone(webhookRow("key.example.com"));
    await hasFocus(section("Webhooks").getByRole("heading"));
    await vi.waitFor(async () => expect(await message()).not.toContain("key.example.com"), WAIT);
    await webhookRow("own.example.com").waitFor();

    // Only an owner can read the addresses.
    await change("Eda", { signIn: true });
    await signIn(address("eda"));
    await section("API keys").waitFor();
    expect(await section("Webhooks").count()).toBe(0);
  });

  it("leave their webhooks behind also after a lower role, with those of the people they invited", async () => {
    const { domain, address, ask, change } = await newShop();
    await change("Eda", { role: "owner" });
    // For a person of Shopify without the other sign-in, the role is the only thing to change.
    const guest = { email: address("guest"), role: "owner" };
    expect((await ask("POST", "/v1/people", guest, EDA)).status).toBe(201);
    const url = "https://eda.example.com/";
    expect((await ask("POST", "/v1/webhooks", { url }, EDA)).status).toBe(201);
    await signIn(guest.email);
    const made = await page.evaluate(async () => {
      const { stores } = await (await fetch("/auth/session")).json();
      return fetch("/v1/webhooks", {
        method: "POST",
        headers: { "content-type": "application/json", "primrow-store": stores[0].id },
        body: JSON.stringify({ url: "https://guest.example.com/" }),
      }).then(({ status }) => status);
    });
    expect(made).toBe(201);

    await openInShopify(domain, OLIVE);
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await button("Save Eda Example").click();
    await told(
      "status",
      /^Saved: Eda Example\. .*webhooks .*: “https:\/\/eda\.example\.com\/”, “https:\/\/guest\.example\.com\/”/,
    );

    // A different owner is faster.
    const { webhooks } = (await (await ask("GET", "/v1/webhooks")).json()) as {
      webhooks: { id: string; url: string }[];
    };
    const id = webhooks.find((webhook) => webhook.url === url)?.id;
    expect((await ask("DELETE", `/v1/webhooks/${id}`)).status).toBe(204);
    await button(/^Delete the webhook .*eda/).click();
    await button(/^Confirm: delete the webhook .*eda/).click();
    await gone(webhookRow("eda.example.com"));
    await hasFocus(section("Webhooks").getByRole("heading"));

    // The page of a person who is no owner now has no list of webhooks.
    await change("Vic", { role: "owner" });
    await page.reload();
    await page.getByLabel("Role of Olive Example").selectOption("viewer");
    await button("Save Olive Example").click();
    await told("status", "Saved: Olive Example.");
    await gone(section("Webhooks"));
    expect(await message()).not.toContain("webhooks");
  });

  it("lose their access also when the page cannot read the webhooks", async () => {
    const { domain, address, invite, find } = await newShop();
    await invite(address("guest"), "owner");
    await openInShopify(domain, OLIVE);
    await page.route("**/v1/webhooks", (route) => route.abort());
    await button(`Remove ${address("guest")}`).click();
    await button(`Confirm: remove ${address("guest")}`).click();
    await told("status", "has no access now. Primrow cannot tell now if this person made webhooks");
    expect(await find("guest")).toBeUndefined();
  });

  /** A guest with the role owner, who made the secret key "First" on the page. */
  async function shopWithGuest() {
    const shop = await newShop();
    const guest = shop.address("guest");
    await shop.invite(guest, "owner");
    await signIn(guest);
    await createKey("First", "secret");
    const removeGuest = async () => {
      await button(`Remove ${guest}`).click();
      await button(`Confirm: remove ${guest}`).click();
      await told("status", `${guest} has no access now.`);
    };
    return { ...shop, guest, removeGuest };
  }

  it("show who invited them, and the page names the ones who stay after a removal", async () => {
    const { domain, address, guest, invite, removeGuest } = await shopWithGuest();
    const [second, third, other] = [address("second"), address("third"), address("other")];
    const inviteOnPage = async (email: string, role: string) => {
      await section("People").getByLabel("Email").fill(email);
      await section("People")
        .getByRole("combobox", { name: "Role", exact: true })
        .selectOption(role);
      await button("Invite").click();
      await told("status", `${email} can now sign in`);
    };
    await inviteOnPage(second, "owner");
    await button("Sign out").click();
    await signIn(second);
    await inviteOnPage(third, "viewer");
    await invite(other, "viewer");

    await openInShopify(domain, OLIVE);
    const inviterOf = (email: string) =>
      row(email).filter({ has: page.getByRole("button", { name: `Remove ${email}` }) });
    await inviterOf(guest).getByText("invited by Olive Example").waitFor();
    await inviterOf(second).getByText(`invited by ${guest}`).waitFor();
    await inviterOf(third).getByText(`invited by ${second}`).waitFor();
    expect(await row("Eda Example").textContent()).not.toContain("invited by");

    await button(`Remove ${second}`).click();
    await button(`Confirm: remove ${second}`).click();
    await told("status", `${second} has no access now.`);
    await told("status", `still have access: “${third}” (viewer).`);
    await inviterOf(third).getByText("invited by a person without access now").waitFor();

    // The person between them is gone already.
    await removeGuest();
    await told("status", `still have access: “${third}” (viewer).`);
    await told("status", "still operate until an owner deletes them below: “First” (secret).");
    expect(await message(), "invited by a different person").not.toContain(other);
    await button(`Remove ${third}`).click();
    await button(`Confirm: remove ${third}`).click();
    await told("status", `${third} has no access now.`);
    await gone(row(third));
    expect(await message()).not.toContain("still have access");
    expect(await message(), "the key still operates").toContain("“First” (secret)");
  });

  it("leave the people from Shopify to whom they gave a higher role, and the page names them", async () => {
    const { domain, address, guest, removeGuest } = await shopWithGuest();
    await page.getByLabel("Role of Eda Example").selectOption("owner");
    await page.getByLabel("Eda Example can sign in without Shopify").check();
    await button("Save Eda Example").click();
    await told("status", "Saved: Eda Example.");
    await button("Sign out").click();
    await signIn(address("eda"));
    await createKey("Second", "secret");
    await page.getByLabel("Role of Vic Example").selectOption("owner");
    await button("Save Vic Example").click();
    await told("status", "Saved: Vic Example.");

    await openInShopify(domain, OLIVE);
    // The row stays after the message, and an owner also sees it when the guest removed the own entry.
    const eda = page.getByRole("row").filter({ has: page.getByLabel("Role of Eda Example") });
    await eda.getByText(`access from ${guest}`).waitFor();
    await removeGuest();
    await eda.getByText("access from a person without access now").waitFor();
    // Two people can give the sign-in to each other. The list must not hide the one before them.
    const vic = page.getByRole("row").filter({ has: page.getByLabel("Role of Vic Example") });
    await vic.getByText("access from Eda Example").waitFor();
    await vic.getByText("also from a person without access now").waitFor();
    expect(await eda.textContent(), "the row tells it already").not.toContain("also from");
    await told("status", "a higher role or the sign-in from this person");
    await told("status", "still have access: “Eda Example” (owner), “Vic Example” (owner).");
    await told("status", "“First” (secret), “Second” (secret)");

    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await page.getByLabel("Eda Example can sign in without Shopify").uncheck();
    await button("Save Eda Example").click();
    await told("status", "Saved: Eda Example.");
    await gone(button("Save Eda Example"));
    await told("status", "still have access: “Vic Example” (owner).");
    expect(await eda.textContent()).not.toContain("access from");
  });

  it("leave also the keys of the people whom they invited, when these people have no access", async () => {
    const { domain, address, change, guest, removeGuest } = await shopWithGuest();
    const [second, third] = [address("second"), address("third")];
    for (const email of [second, third]) {
      await section("People").getByLabel("Email").fill(email);
      await section("People")
        .getByRole("combobox", { name: "Role", exact: true })
        .selectOption("owner");
      await button("Invite").click();
      await told("status", `${email} can now sign in`);
    }
    for (const [email, name] of [
      [second, "Second"],
      [third, "Third"],
    ] as const) {
      await button("Sign out").click();
      await signIn(email);
      await createKey(name, "secret");
      await createKey(`Next of ${name}`, "public");
    }
    await button("Sign out").click();
    await signIn(guest);
    await button(`Remove ${second}`).click();
    await button(`Confirm: remove ${second}`).click();
    await told("status", `${second} has no access now.`);
    await change("third", { signIn: false });

    await openInShopify(domain, OLIVE);
    await removeGuest();
    expect(await message()).toContain(
      "“First” (secret), “Second” (secret), “Next of Second” (public), “Third” (secret), “Next of Third” (public)",
    );
    expect(await message(), "nobody has access").not.toContain("still have access");
  });

  it("keep their names in the message until nothing is left", async () => {
    const { domain, address, source, ask, change, find } = await newShop();
    const [early, zoe] = [address("early"), address("zoe")];
    await change("Eda", { role: "owner" });
    for (const email of [early, zoe]) {
      expect((await ask("POST", "/v1/people", { email, role: "editor" }, EDA)).status).toBe(201);
    }
    // This person now comes from Shopify, and cannot sign in without it.
    source.staff["4"] = {
      ...{ first_name: "Zoe", last_name: "Example", email: zoe },
      ...{ email_verified: true, account_owner: false },
    };
    expect((await server.openApp(domain, "4")).status).toBe(200);
    await change("zoe", { signIn: false });
    expect(await find("zoe")).toMatchObject({ isInvited: false, signIn: false });
    const key = { type: "secret", name: "Server" };
    expect((await ask("POST", "/v1/keys", key, EDA)).status).toBe(201);

    await openInShopify(domain, OLIVE);
    const save = async (name: string, role: string) => {
      await page.getByLabel(`Role of ${name}`).selectOption(role);
      await button(`Save ${name}`).click();
      await told("status", `Saved: ${name}.`);
      await gone(button(`Save ${name}`));
    };
    await save("Eda Example", "viewer");
    await told("status", `still have access: “${early}” (editor), “Zoe Example” (editor).`);
    expect(await message()).toContain("the role and the sign-in of each other person");

    // The steps of the owner. Each one is a change of a different person.
    await button(`Remove ${early}`).click();
    await button(`Confirm: remove ${early}`).click();
    await told("status", `${early} has no access now.`);
    await told("status", "Saved: Eda Example.");
    await told("status", "still have access: “Zoe Example” (editor).");
    await save("Vic Example", "editor");
    await section("People").getByLabel("Email").fill(address("new"));
    await button("Invite").click();
    await told("status", `${address("new")} can now sign in`);
    for (const view of ["Reports", "People and keys"]) await button(view).click();
    await told("status", "still have access: “Zoe Example” (editor).");
    expect(await message()).toContain("“Server” (secret)");
    expect(await message(), "a message without a person").not.toContain("can now sign in");
    await deleteKey("Server");
    await gone(keyRow("Server"));
    expect(await message()).not.toContain("Server");
    await told("status", "“Zoe Example” (editor)");
    // Zoe is still in the list, so only the owner of the store can end this message.
    await button("Close the message").click();
    expect(await message()).toBe("");
    expect(await button("Close the message").count()).toBe(0);
  });

  it("leave the owner a list to examine, also when no key and no invited person is left", async () => {
    const { domain, address, invite, ask, change } = await newShop();
    const guest = address("guest");
    await invite(guest, "owner");
    await change("Eda", { role: "owner", signIn: true });
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Shop" }, EDA)).status).toBe(201);
    await openInShopify(domain, OLIVE);
    await button(`Remove ${guest}`).click();
    await button(`Confirm: remove ${guest}`).click();
    await told("status", `${guest} has no access now.`);
    expect(await message()).toBe(`${guest} has no access now.${EXAMINE}`);
    await gone(row(guest));
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await button("Save Eda Example").click();
    await told("status", "Saved: Eda Example.");
    expect(await message(), "only a lower role").toBe("Saved: Eda Example.");
    await gone(button("Save Eda Example"));

    // An older message with nothing left does not add the sentence to a newer one.
    await page.getByLabel("Eda Example can sign in without Shopify").uncheck();
    await button("Save Eda Example").click();
    await told("status", "“Shop” (public)");
    await gone(button("Save Eda Example"));
    await page.getByLabel("Role of Vic Example").selectOption("editor");
    await button("Save Vic Example").click();
    await told("status", "Saved: Vic Example.");
    await gone(button("Save Vic Example"));
    expect(await message()).toContain("“Shop” (public)");
    await deleteKey("Shop");
    await gone(keyRow("Shop"));
    expect(await message()).toBe("Saved: Vic Example.");
  });

  it.each([
    ["a lower role", false],
    ["the end of the sign-in and a lower role", true],
  ])("keep their names in the message when the sign-in comes back after %s", async (_, hasLeft) => {
    const { domain, address, ask, change } = await newShop();
    await change("Eda", { role: "owner", signIn: hasLeft });
    for (const [type, name] of [
      ["secret", "Server"],
      ["public", "Shop"],
    ]) {
      expect((await ask("POST", "/v1/keys", { type, name }, EDA)).status).toBe(201);
    }
    const guest = { email: address("guest"), role: "editor" };
    expect((await ask("POST", "/v1/people", guest, EDA)).status).toBe(201);
    await openInShopify(domain, OLIVE);
    const signInBox = page.getByLabel("Eda Example can sign in without Shopify");
    const save = async () => {
      await button("Save Eda Example").click();
      await gone(button("Save Eda Example"));
    };
    if (hasLeft) {
      await signInBox.uncheck();
      await save();
    }
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await save();
    await told("status", "“Server” (secret)");
    await signInBox.check();
    await save();
    await told("status", `still have access: “${guest.email}” (editor).`);
    expect(await message()).toContain("more than the role viewer permits");
    expect(await message()).toContain("below: “Server” (secret).");
    // The person has all rights again.
    await page.getByLabel("Role of Eda Example").selectOption("owner");
    await save();
    expect(await message()).toBe("Saved: Eda Example.");
  });

  it("keep the names of all keys in the message when a lower role comes after the sign-in", async () => {
    const { domain, address, ask, change } = await newShop();
    await change("Eda", { role: "owner", signIn: true });
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Shop" }, EDA)).status).toBe(201);
    await openInShopify(domain, OLIVE);
    await page.getByLabel("Eda Example can sign in without Shopify").uncheck();
    await button("Save Eda Example").click();
    await told("status", "“Shop” (public)");
    await gone(button("Save Eda Example"));
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await button("Save Eda Example").click();
    await gone(button("Save Eda Example"));
    await told("status", "“Shop” (public)");
    await deleteKey("Shop");
    await gone(keyRow("Shop"));
    expect(await message()).toBe(`Saved: Eda Example.${EXAMINE}`);
    expect(await button("Close the message").count(), "nothing is left").toBe(0);
    await section("People").getByLabel("Email").fill(address("new"));
    await button("Invite").click();
    await told("status", `${address("new")} can now sign in`);
    expect(await message()).not.toContain("Eda");
    await section("People").getByLabel("Email").fill(address("new"));
    await button("Invite").click();
    await told("alert", "already in the list");
    expect(await message(), "an old success next to a refusal").toBe("");
  });

  it("stay after the person who invited them gets less access, and the page names them", async () => {
    const { domain, address, ask, change, find } = await newShop();
    const inviteAsEda = async (name: string) =>
      expect(
        (await ask("POST", "/v1/people", { email: address(name), role: "editor" }, EDA)).status,
      ).toBe(201);
    await change("Eda", { role: "owner", signIn: true });
    await inviteAsEda("early");
    await inviteAsEda("stopped");
    await change("stopped", { signIn: false });
    await openInShopify(domain, OLIVE);
    await page.route(
      "**/v1/people/*",
      async (route) => {
        await inviteAsEda("late");
        await route.continue();
      },
      { times: 1 },
    );
    const names = `still have access: “${address("early")}” (editor), “${address("late")}” (editor).`;
    const save = async () => {
      await button("Save Eda Example").click();
      await told("status", "Saved: Eda Example.");
      await gone(button("Save Eda Example"));
    };
    const role = page.getByLabel("Role of Eda Example");
    await role.selectOption("editor");
    await save();
    await told("status", names);
    expect(await message(), "a person without access").not.toContain(address("stopped"));
    await role.selectOption("owner");
    await save();
    expect(await message()).toBe("Saved: Eda Example.");
    await page.getByLabel("Eda Example can sign in without Shopify").uncheck();
    await save();
    await told("status", names);
    expect(await find("early"), "Primrow removes nobody").toMatchObject({ signIn: true });
  });

  it("leave also a key behind that they made at the moment of the removal", async () => {
    const { domain, removeGuest } = await shopWithGuest();
    const session = await context.request.get(`${server.url}/auth/session`);
    const { stores } = (await session.json()) as { stores: { id: string }[] };
    await openInShopify(domain, OLIVE);
    await page.route("**/v1/people/*", async (route) => {
      // Time for a page that asks for the keys too early.
      await page.waitForTimeout(300);
      const made = await context.request.post(`${server.url}/v1/keys`, {
        headers: { origin: server.url, "primrow-store": stores[0]?.id ?? "" },
        data: { type: "secret", name: "Last" },
      });
      expect(made.status()).toBe(201);
      await route.continue();
    });
    await removeGuest();
    expect(await message()).toContain("“Last” (secret)");
  });

  it("keep their secret keys after a lower role, and the page tells the owner which ones", async () => {
    const { domain, ask, change } = await newShop();
    await change("Eda", { role: "owner" });
    await openInShopify(domain, OLIVE);
    const save = async (name: string, role: string) => {
      await page.getByLabel(`Role of ${name}`).selectOption(role);
      await button(`Save ${name}`).click();
      await told("status", `Saved: ${name}.`);
      await gone(button(`Save ${name}`));
      return message();
    };
    // A public key can only search, and all people can do this.
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Shop" }, EDA)).status).toBe(201);
    expect(await save("Eda Example", "editor")).toBe("Saved: Eda Example.");
    expect(await save("Eda Example", "owner")).toBe("Saved: Eda Example.");

    for (const name of ["Server", "Next"]) {
      expect((await ask("POST", "/v1/keys", { type: "secret", name }, EDA)).status).toBe(201);
    }
    for (const role of ["editor", "viewer"]) {
      const text = await save("Eda Example", role);
      expect(text).toMatch(/still operate.*“Server” \(secret\), “Next” \(secret\)/);
      expect(text).toContain(`more than the role ${role}`);
      expect(text, "a key that can only search").not.toContain("Shop");
    }
    expect(await save("Eda Example", "owner")).toBe("Saved: Eda Example.");
    expect(await save("Vic Example", "editor"), "no key").toBe("Saved: Vic Example.");
  });

  it("tell their API keys also when they lose only the sign-in without Shopify", async () => {
    const { domain, change, ask } = await newShop();
    await change("Eda", { role: "owner", signIn: true });
    await change("Vic", { signIn: true });
    const key = { type: "secret", name: "Server" };
    await openInShopify(domain, OLIVE);
    // The page read its list before this key.
    expect((await ask("POST", "/v1/keys", key, EDA)).status).toBe(201);
    const status = section("People").getByRole("status");
    for (const name of ["Vic Example", "Eda Example"]) {
      await page.getByLabel(`${name} can sign in without Shopify`).uncheck();
      await button(`Save ${name}`).click();
      await told("status", `Saved: ${name}.`);
      if (name === "Vic Example") {
        expect(await status.textContent()).toBe(`Saved: ${name}.${EXAMINE}`);
      }
      await gone(button(`Save ${name}`));
    }
    expect(await status.textContent()).toMatch(/still operate.*“Server” \(secret\)/);
    await keyRow("Server").getByText("made by Eda Example").waitFor();
  });

  it("tell all their API keys also when the first list of the page comes last", async () => {
    const { domain, change, ask } = await newShop();
    await change("Eda", { role: "owner", signIn: true });
    const isRead = Promise.withResolvers<void>();
    const isTold = Promise.withResolvers<void>();
    await page.route(
      "**/v1/keys",
      async (route) => {
        const response = await route.fetch();
        isRead.resolve();
        await isTold.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const first = page.waitForRequest("**/v1/keys");
    await openInShopify(domain, OLIVE);
    await isRead.promise;
    const key = { type: "secret", name: "Server" };
    expect((await ask("POST", "/v1/keys", key, EDA)).status).toBe(201);
    await page.getByLabel("Eda Example can sign in without Shopify").uncheck();
    await button("Save Eda Example").click();
    await told("status", "“Server” (secret)");

    isTold.resolve();
    await (await (await first).response())?.finished();
    // The page gets some time to use the list.
    await page.waitForTimeout(300);
    expect(await message()).toContain("“Server” (secret)");
    expect(await keyRow("Server").count()).toBe(1);
  });

  it("lose their access also when the page cannot read the API keys", async () => {
    const { domain, address, invite, find } = await newShop();
    await invite(address("guest"), "owner");
    await openInShopify(domain, OLIVE);
    await page.route("**/v1/keys", (route) => route.abort());
    await button(`Remove ${address("guest")}`).click();
    await button(`Confirm: remove ${address("guest")}`).click();
    await told("status", "has no access now. Primrow cannot tell now if this person made API keys");
    expect(await find("guest")).toBeUndefined();
  });

  it("are not in the list of the API keys when the server does not know who made a key", async () => {
    const { domain, ask } = await newShop();
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Theme" })).status).toBe(201);
    await page.route("**/v1/keys", async (route) => {
      const response = await route.fetch();
      const { keys } = (await response.json()) as { keys: { madeBy?: object }[] };
      expect(keys[0]?.madeBy).toBeDefined();
      await route.fulfill({ response, json: { keys: keys.map(({ madeBy: _, ...key }) => key) } });
    });
    await openInShopify(domain, OLIVE);
    await keyRow("Theme").waitFor();
    expect(await keyRow("Theme").textContent()).not.toContain("made by");
  });

  it("let a held Tab key go past the buttons", async () => {
    const { domain, address, invite, ask } = await newShop();
    await invite(address("guest"), "viewer");
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Theme" })).status).toBe(201);
    await openInShopify(domain, OLIVE);
    await button(/^Delete/).waitFor();
    for (const name of [`Remove ${address("guest")}`, /^Delete/]) {
      await button(name).focus();
      await page.keyboard.press("Shift+Tab");
      const isFocused = () => button(name).evaluate((one) => one === document.activeElement);
      await page.keyboard.down("Tab");
      expect(await isFocused()).toBe(true);
      await page.keyboard.down("Tab");
      await page.keyboard.up("Tab");
      expect(await isFocused()).toBe(false);
    }
  });

  it.each([
    ["an editor", EDA],
    ["a viewer", VIC],
  ])("show no action that %s cannot do", async (_, user) => {
    const { domain, ask } = await newShop();
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Theme" })).status).toBe(201);
    // The list of the first steps has its own test.
    expect((await ask("DELETE", "/shopify/first-steps", undefined, user)).status).toBe(204);
    await openInShopify(domain, user);
    await section("API keys").getByText("Theme").waitFor();
    expect(await section("People").getByRole("row").count()).toBe(4);
    // All persons can use the menu of the page. Nothing else on the page is an action.
    const menu = page.getByRole("navigation");
    for (const role of ["button", "combobox", "checkbox", "textbox"] as const) {
      expect(await page.getByRole(role).count(), role).toBe(await menu.getByRole(role).count());
    }
  });

  it("wait for a new token of Shopify when the old one is too old", async () => {
    const { domain } = await newShop();
    let refusals = 0;
    await page.route("**/v1/people", (route) =>
      refusals++ === 0 ? route.fulfill({ status: 401, body: "{}" }) : route.continue(),
    );
    await openInShopify(domain, OLIVE);
    expect(refusals).toBeGreaterThan(1);
  });

  it("keep an API key after a double click, and delete it after a decision", async () => {
    const { domain, ask } = await newShop();
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Theme" })).status).toBe(201);
    await openInShopify(domain, OLIVE);
    const count = async () =>
      ((await (await ask("GET", "/v1/keys")).json()) as { keys: unknown[] }).keys.length;
    await button(/^Delete/).dblclick();
    await page.waitForTimeout(300);
    expect(await count()).toBe(1);
    await button("Keep it").click();
    await holdEnter(/^Delete/);
    expect(await count()).toBe(1);
    // The page read its list before a different owner made this key.
    expect((await ask("POST", "/v1/keys", { type: "secret", name: "New" })).status).toBe(201);
    await button(/^Confirm: delete/).click();
    await gone(keyRow("Theme"));
    await keyRow("New").waitFor();
    expect(await count()).toBe(1);
  });

  it("see a new API key also when the list does not come after it", async () => {
    const { domain, ask } = await newShop();
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Theme" })).status).toBe(201);
    await openInShopify(domain, OLIVE);
    await keyRow("Theme").waitFor();
    await page.route("**/v1/keys", (route) =>
      route.request().method() === "GET" ? route.abort() : route.continue(),
    );
    const create = async (name: string, type: string) => {
      await section("API keys").getByLabel("Name").fill(name);
      await section("API keys").getByLabel("Type").selectOption(type);
      await button("Create key").click();
      await keyRow(name).getByText("made by Olive Example").waitFor();
    };
    await create("Shop", "public");
    expect(await keyRow("Shop").getByText(/^pk_/).count()).toBe(1);
    await create("Server", "secret");
    const secret = await page.getByLabel("Secret key “Server”").inputValue();
    expect(secret).toMatch(/^sk_/);
    expect(await keyRow("Server").textContent(), "only the field shows it").not.toContain(secret);
    expect(await section("API keys").getByText("does not answer").count()).toBe(0);
    await keyRow("Theme").waitFor();
  });

  it("see a new API key also when an older list comes after it", async () => {
    const { domain, ask } = await newShop();
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Theme" })).status).toBe(201);
    const isCreated = Promise.withResolvers<void>();
    await page.route("**/v1/keys", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      await isCreated.promise;
      await route.fulfill({ response });
    });
    await openInShopify(domain, OLIVE);
    await section("API keys").getByLabel("Name").fill("Shop");
    await button("Create key").click();
    await keyRow("Shop").waitFor();
    isCreated.resolve();
    await keyRow("Theme").waitFor();
    expect(await keyRow("Shop").count()).toBe(1);
  });

  it("see a new API key one time when a list has it before the answer comes", async () => {
    const { domain } = await newShop();
    const [isCreated, isListed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    await page.route("**/v1/keys", async (route) => {
      const isList = route.request().method() === "GET";
      if (isList) await isCreated.promise;
      const response = await route.fetch();
      if (!isList) {
        isCreated.resolve();
        await isListed.promise;
      }
      await route.fulfill({ response });
    });
    await openInShopify(domain, OLIVE);
    await section("API keys").getByLabel("Name").fill("Shop");
    await button("Create key").click();
    await keyRow("Shop").waitFor();
    isListed.resolve();
    await vi.waitUntil(
      async () => (await section("API keys").getByLabel("Name").inputValue()) === "",
      WAIT,
    );
    await page.waitForTimeout(300);
    expect(await keyRow("Shop").count()).toBe(1);
  });

  it("see no deleted API key, also when the list does not come or the key was gone already", async () => {
    const { domain, ask, guest, removeGuest } = await shopWithGuest();
    await createKey("Second", "secret");
    await createKey("Third", "secret");
    const { keys } = (await (await ask("GET", "/v1/keys")).json()) as {
      keys: { id: string; name: string }[];
    };
    const second = keys.find(({ name }) => name === "Second");
    await openInShopify(domain, OLIVE);
    await removeGuest();
    // A different owner is faster.
    expect((await ask("DELETE", `/v1/keys/${second?.id}`)).status).toBe(204);
    await deleteKey("Second");
    await told("alert", "no key with this ID");
    expect(await keyRow("Second").count()).toBe(0);
    expect(await message()).toContain("“First” (secret), “Third” (secret)");

    // A program between the page and the server does not know the keys.
    await page.route("**/v1/keys/*", (route) => route.fulfill({ status: 404, body: "" }), {
      times: 1,
    });
    await deleteKey("Third");
    await told("alert", "The server gave no answer");
    expect(await keyRow("Third").count(), "the key still operates").toBe(1);
    expect(await message()).toContain("“Third” (secret)");

    await page.route("**/v1/keys", (route) => route.abort());
    await deleteKey("First");
    await told("alert", "The key “First” is deleted");
    expect(await keyRow("First").count()).toBe(0);
    expect(await message()).toContain(`${guest} has no access now.`);
    expect(await message()).not.toContain("First");
    expect(await message()).toContain("“Third” (secret)");
    await deleteKey("Third");
    await gone(keyRow("Third"));
    expect(await message()).toBe(`${guest} has no access now.${EXAMINE}`);
  });

  // A slow database, a lost connection, and the proxy during a restart of the server.
  it.each([
    ["503", { status: 503, json: { error: "The service is not available now." } }],
    ["500", { status: 500, json: { error: "The server has a problem." } }],
    ["no answer", undefined],
    ["the 502 of a proxy", { status: 502, body: "" }],
  ])("come also when the first answer to each read is %s", async (_, answer) => {
    const { domain, ask } = await newShop();
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Theme" })).status).toBe(201);
    const failed = new Set<string>();
    await page.route("**/v1/**", (route) => {
      const url = route.request().url();
      if (failed.has(url)) return route.continue();
      failed.add(url);
      return answer ? route.fulfill(answer) : route.abort();
    });
    await openInShopify(domain, OLIVE);
    await keyRow("Theme").waitFor();
    expect([...failed].join()).toMatch(/people.*keys|keys.*people/);
    expect(await page.getByRole("alert").allTextContents()).toEqual([]);
  });

  it("keep the newest list when an older one comes after it", async () => {
    const { domain } = await newShop();
    await openInShopify(domain, OLIVE);
    const isSaved = Promise.withResolvers<void>();
    const oldList = Promise.withResolvers<void>();
    await page.route(
      "**/v1/people",
      async (route) => {
        const response = await route.fetch();
        await isSaved.promise;
        await route.fulfill({ response });
        oldList.resolve();
      },
      { times: 1 },
    );
    await page.getByLabel("Role of Vic Example").selectOption("editor");
    await button("Save Vic Example").click();
    await told("status", "Saved: Vic Example");
    // The buttons wait for the list, but not after the person was in a different view.
    await button("Filters").click();
    await button("People and keys").click();
    const role = page.getByLabel("Role of Eda Example");
    await role.selectOption("viewer");
    await button("Save Eda Example").click();
    await told("status", "Saved: Eda Example");
    await row("Vic Example").getByRole("combobox").and(page.locator(":enabled")).waitFor();
    isSaved.resolve();
    await oldList.promise;
    await page.waitForTimeout(300);
    expect(await role.inputValue()).toBe("viewer");
  });

  it("show an older list when the newest one does not come", async () => {
    const { domain } = await newShop();
    await openInShopify(domain, OLIVE);
    const isOver = Promise.withResolvers<void>();
    let reads = 0;
    await page.route("**/v1/people", async (route) => {
      if (++reads > 1) return route.abort();
      const response = await route.fetch();
      await isOver.promise;
      await route.fulfill({ response });
    });
    const role = page.getByLabel("Role of Vic Example");
    await role.selectOption("editor");
    await button("Save Vic Example").click();
    await told("status", "Saved: Vic Example");
    await button("Filters").click();
    await button("People and keys").click();
    expect(await role.inputValue()).toBe("viewer");
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await button("Save Eda Example").click();
    await told("alert", "The list below is old");
    isOver.resolve();
    await vi.waitFor(async () => expect(await role.inputValue()).toBe("editor"), WAIT);
  });

  it("send a change only one time, because the server can have it already", async () => {
    const { domain, find } = await newShop();
    await openInShopify(domain, OLIVE);
    let sent = 0;
    await page.route("**/v1/people/*", async (route) => {
      sent++;
      await route.fetch();
      await route.abort();
    });
    await page.getByLabel("Role of Eda Example").selectOption("viewer");
    await button("Save Eda Example").click();
    await told("alert", "The server does not answer");
    // The page reads again after one second.
    await page.waitForTimeout(1500);
    expect(sent).toBe(1);
    expect(await find("Eda")).toMatchObject({ role: "viewer" });
  });

  it("do not hide the API keys when their list does not come", async () => {
    const { domain, ask } = await newShop();
    expect((await ask("POST", "/v1/keys", { type: "public", name: "Theme" })).status).toBe(201);
    await page.route("**/v1/people", (route) => route.abort());
    const opened = openInShopify(domain, OLIVE).catch(() => {});
    await section("API keys").getByText("Theme").waitFor();
    await opened;
  });

  it("come also when the server does not tell if it has the sign-in", async () => {
    const { domain } = await newShop();
    await page.route("**/auth/session", () => {});
    await openInShopify(domain, OLIVE);
    await section("People").getByText("Olive Example").first().waitFor();
    expect(await section("People").getByRole("checkbox").count()).toBe(0);
  });

  it("have no sign-in on a server without its settings", async () => {
    const { domain } = await newShop();
    const { url } = server;
    await page.route(`${url}/auth/session`, (route) => route.fulfill({ status: 404, body: "{}" }));
    await openInShopify(domain, OLIVE);
    await page.getByLabel("Role of Eda Example").waitFor();
    expect(await page.getByRole("checkbox").count()).toBe(0);
    expect(await button("Invite").count()).toBe(0);
  });
});
