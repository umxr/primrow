// UMA-309: a person sees who changed the rules and what, and brings an old version back.
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const WAIT = { timeout: 5000 };
/** Shoppers get a change in less than 10 seconds. */
const IN_TIME = { timeout: 15_000, interval: 200 };
const VIEWER = "2";
const SUMMER = gid("Collection", 1);
const products = (...ids: number[]) => ids.map((id) => gid("Product", id));

let database: TestDatabase;
let shopify: FalseShopify;
let pages: Awaited<ReturnType<typeof buildPages>>;
let browser: Browser;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  browser = await startBrowser();
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  [shopify, pages] = await Promise.all([startFalseShopify(), buildPages()]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
    ADMIN_DIR: pages.folder,
  });
  await server.start();
}, 300_000);
afterAll(async () => {
  await Promise.all([browser?.close(), server?.crash()]);
  await Promise.all([shopify?.close(), database?.stop(), pages?.remove()]);
});

let context: BrowserContext;
let page: Page;
let errors: string[];
beforeEach(async () => {
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const told = (role: "alert" | "status", text: string | RegExp) =>
  page.getByRole(role).filter({ hasText: text }).waitFor();
const history = () => page.getByRole("region", { name: "History" });
const entries = () => page.getByRole("list", { name: "History" }).locator("> li");
const entry = (version: number) =>
  entries().filter({ has: page.getByRole("heading", { name: `Version ${version}`, exact: true }) });
const waitForVersions = (...expected: number[]) =>
  vi.waitFor(async () => {
    const titles = await entries().getByRole("heading").allTextContents();
    expect(titles).toEqual(expected.map((version) => `Version ${version}`));
  }, WAIT);
async function changesOf(version: number) {
  await entry(version).getByText("Changes", { exact: true }).click();
  const all = page.getByRole("list", { name: `Changes of version ${version}` });
  await all.waitFor();
  return all.getByRole("listitem").allTextContents();
}

async function newShop(collections = [{ id: 1, title: "Summer", productIds: [1, 2, 3] }]) {
  const shop = await installShop(server, shopify, `past-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: "Shirt" })),
    collections,
  });
  await vi.waitFor(async () => expect((await shop.get("search")).total).toBe(3), IN_TIME);
  // The import saves them after the products.
  const known = async () =>
    ((await (await shop.send("GET", "collections")).json()) as { total: number }).total;
  await vi.waitFor(async () => expect(await known()).toBe(collections.length), IN_TIME);
  const draft = async () =>
    (await (await shop.send("GET", "rules/draft")).json()) as {
      version: number;
      published: boolean;
      rules: object[];
    };
  /** Saves as the owner of the store. */
  async function save(rules: object[], others: object = {}) {
    const init = { method: "PUT", body: JSON.stringify({ rules, ...others }) };
    const response = await server.asMerchant(shop.domain, "/v1/rules/draft", init);
    expect(response.status).toBe(200);
    return ((await response.json()) as { version: number }).version;
  }
  async function publish(rules: object[], others?: object) {
    const version = await save(rules, others);
    expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  }
  const firstForShopper = async () => (await shop.get("search", { q: "shirt" })).products[0]?.id;
  return { ...shop, draft, save, publish, firstForShopper };
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await button("History").click();
  await history().waitFor();
}

it("tells who changed and published each version, and which one shoppers have", async () => {
  const shop = await newShop();
  await open(shop);
  await history().getByText("Nobody published rules yet.").waitFor();
  await shop.publish([{ queries: ["shirt"], pin: products(1) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  await shop.save([]);
  await page.reload();
  // A draft is not a part of the history.
  await waitForVersions(2, 1);
  await history()
    .getByText("Each saved change uses a number, but only a publication is in this list.")
    .waitFor();
  const { people } = (await (await server.asMerchant(shop.domain, "/v1/people")).json()) as {
    people: { name: string }[];
  };
  await entry(2).getByText("Shoppers have this version").waitFor();
  expect(await entry(1).getByText("Shoppers have this version").count()).toBe(0);
  await entry(2).getByText("Published by the key “Test”").waitFor();
  await entry(2).getByText(`Changed by ${people[0]?.name}`).waitFor();
  expect(await entry(2).locator("time").getAttribute("datetime")).toMatch(/^\d{4}-.*Z$/);

  // The history stays after the key is gone.
  const { keys } = (await (await server.asMerchant(shop.domain, "/v1/keys")).json()) as {
    keys: { id: string }[];
  };
  for (const { id } of keys) {
    await server.asMerchant(shop.domain, `/v1/keys/${id}`, { method: "DELETE" });
  }
  await page.reload();
  await entry(2).getByText("Published by a deleted key").waitFor();
  await page.route("**/v1/people", (route) => route.fulfill({ json: { people: [] } }));
  await page.reload();
  await entry(2).getByText("Changed by a person without access now").waitFor();
  // Without an answer, the page does not know if the person has access.
  await page.route("**/v1/people", (route) => route.abort());
  await page.reload();
  await entry(2).getByText("Changed by a person", { exact: false }).waitFor();
  expect(await entry(2).getByText("without access").count()).toBe(0);
});

it("shows the versions also when the list of the API keys does not come", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(1) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  await page.route("**/v1/keys", (route) => route.abort());
  await open(shop);
  await waitForVersions(2, 1);
  // The page does not know if somebody deleted the key.
  await entry(2).getByText("Published by a key").waitFor();

  // The same for a key that is newer than the last list of the page.
  await page.unroute("**/v1/keys");
  await page.reload();
  await entry(2).getByText("Published by the key “Test”").waitFor();
  const version = await shop.save([]);
  const made = await server.asMerchant(shop.domain, "/v1/keys", {
    method: "POST",
    body: JSON.stringify({ type: "secret", name: "New" }),
  });
  const { key } = (await made.json()) as { key: string };
  const published = await fetch(`${server.url}/v1/rules/publish`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ version }),
  });
  expect(published.status).toBe(200);
  await page.route("**/v1/keys", (route) => route.abort());
  await button("Bring version 1 back").click();
  await entry(3).getByText("Published by a key").waitFor();
});

it("tells what each version changed", async () => {
  const shop = await newShop();
  const shirt = { queries: ["shirt"] };
  const summer = { collections: [SUMMER] };
  await shop.publish([
    { ...shirt, pin: products(1, 2) },
    { ...summer, hide: [{ products: products(3) }] },
  ]);
  await shop.publish(
    [
      { ...shirt, pin: products(2, 1), boost: [{ filter: "vendor", values: ["Marlow"] }] },
      { ...summer, hide: [{ products: products(2) }], bury: [{ products: products(1, 3) }] },
      { queries: ["hat"], pin: products(3) },
    ],
    { synonyms: [{ words: ["tee", "shirt"] }], redirects: [{ queries: ["help"], url: "/help" }] },
  );
  await shop.publish([{ ...shirt, pin: products(2, 1) }]);
  await shop.publish([{ ...shirt, pin: products(2, 1) }]);
  await open(shop);
  await waitForVersions(4, 3, 2, 1);
  expect(await changesOf(4)).toEqual(["The same rules as the version before it."]);
  expect(await changesOf(3)).toEqual([
    "“shirt”: Boost no longer has products with Vendor: Marlow.",
    "Summer: the rule is gone.",
    "“hat”: the rule is gone.",
    "Synonym removed: tee = shirt",
    "Redirect removed: help → /help",
  ]);
  expect(await changesOf(2)).toEqual([
    "“shirt”: Pin has a different order. Boost now has products with Vendor: Marlow.",
    "Summer: Bury has 2 more products. Hide has 1 more product and 1 less.",
    "“hat”: Pin has 1 more product.",
    "Synonym added: tee = shirt",
    "Redirect added: help → /help",
  ]);
  expect(await changesOf(1)).toEqual([
    "“shirt”: Pin has 2 more products.",
    "Summer: Hide has 1 more product.",
  ]);
});

it("tells what each version changed in the filters, and brings the old ones back", async () => {
  const shop = await newShop();
  const color = (...groups: object[]) => ({ name: "option.Color", groups });
  const blue = { value: "Blue", labels: { fr: "Bleu" }, values: ["Navy", "Sky"] };
  const red = { value: "Red", values: ["Ruby"] };
  const green = { value: "Green", values: ["Mint"] };
  const versions = [
    [{ name: "vendor" }, color(blue, red)],
    [
      color({ ...blue, labels: { fr: "Bleue" }, values: ["Navy", "Teal"] }, green),
      { name: "price" },
    ],
    [
      { name: "price" },
      color(green, { ...blue, labels: { fr: "Bleue" }, values: ["Navy", "Teal"] }),
    ],
    [],
  ];
  for (const filters of versions) await shop.publish([], { filters });
  // A program that knows only rules changes no filter.
  await shop.publish([]);
  await open(shop);
  await waitForVersions(5, 4, 3, 2, 1);
  expect(await changesOf(5)).toEqual(["The same rules as the version before it."]);
  expect(await changesOf(4)).toEqual(["Filter removed: Price", "Filter removed: Color"]);
  expect(await changesOf(3)).toEqual([
    "Filter Color: The groups have a different order.",
    "The filters have a different order.",
  ]);
  expect(await changesOf(2)).toEqual([
    "Filter added: Price",
    "Filter removed: Vendor",
    "Filter Color: Group added: Green (Mint). Group removed: Red. The group “Blue” now has: Teal. The group “Blue” no longer has: Sky. The group “Blue” has other names in other languages.",
  ]);
  expect(await changesOf(1)).toEqual([
    "Filter added: Vendor",
    "Filter added: Color",
    "Filter Color: Group added: Blue (Navy, Sky). Group added: Red (Ruby).",
  ]);

  await button("Bring version 1 back").click();
  await button("Confirm: bring version 1 back").click();
  await waitForVersions(6, 5, 4, 3, 2, 1);
  expect(await shop.draft()).toMatchObject({ published: true, filters: versions[0] });
});

it("tells the titles of more collections than one answer of the server has", async () => {
  const ids = Array.from({ length: 101 }, (_, place) => place + 1);
  const shop = await newShop(
    ids.map((id) => ({ id, title: `List ${id}`, productIds: id === 1 ? [1, 2, 3] : [] })),
  );
  const one = (id: number) => ({ collections: [gid("Collection", id)], pin: products(1) });
  await shop.publish([...ids.map(one), one(999)]);
  await open(shop);
  await waitForVersions(1);
  expect(await changesOf(1)).toEqual([
    ...ids.map((id) => `List ${id}: Pin has 1 more product.`),
    "a deleted collection: Pin has 1 more product.",
  ]);
});

it("brings an old version back with the keyboard, and shoppers get it", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(3) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  await open(shop);
  await waitForVersions(2, 1);
  // Shoppers have the last version, so it cannot come back.
  expect(await button("Bring version 2 back").count()).toBe(0);
  await button("Bring version 1 back").focus();
  await page.keyboard.press("Enter");
  // One key does not change the store of a merchant.
  await told("status", "Shoppers then get version 1");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await button("Bring version 1 back").waitFor();
  expect((await shop.draft()).version).toBe(2);
  // The button with the focus went away.
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  expect(await focused()).toBe("Bring version 1 back");
  await page.keyboard.press("Enter");
  await button("Confirm: bring version 1 back").waitFor();
  await page.keyboard.press("Enter");
  await waitForVersions(3, 2, 1);
  await entry(3).getByText("Brought version 1 back").waitFor();
  await entry(3).getByText("Shoppers have this version").waitFor();
  // The next Tab key must not start at the top of the page.
  expect(await focused()).toBe("History");
  await expect.poll(shop.firstForShopper, IN_TIME).toBe(products(3)[0]);
  expect(await changesOf(3)).toEqual(["“shirt”: Pin has 1 more product and 1 less."]);
});

it("tells that changes go away, and does not remove those that the person did not see", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(3) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  await open(shop);
  await waitForVersions(2, 1);
  await button("Bring version 1 back").click();
  await told("status", "Shoppers then get version 1");
  // A different person saves a draft before this person confirms.
  const theirs = [{ queries: ["shirt"], pin: products(1) }];
  await shop.save(theirs);
  await button("Confirm: bring version 1 back").click();
  await told("alert", "different person");
  expect(await shop.draft()).toEqual({ version: 3, published: false, rules: theirs });
  await waitForVersions(2, 1);

  await button("Bring version 1 back").click();
  await told("status", "The changes that nobody published go away");
  await button("Confirm: bring version 1 back").click();
  await waitForVersions(4, 2, 1);
  expect(await page.getByRole("alert").count()).toBe(0);
  expect(await shop.draft()).toMatchObject({ version: 4, published: true });
});

it("does not replace a publication that the person did not see", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(3) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  await open(shop);
  await waitForVersions(2, 1);
  // A different person publishes before the first click, and the page shows it.
  await shop.publish([{ queries: ["shirt"], pin: products(1) }]);
  await button("Bring version 1 back").click();
  await waitForVersions(3, 2, 1);
  await entry(3).getByText("Shoppers have this version").waitFor();
  // Nothing goes away that nobody published.
  await told("status", "Shoppers then get version 1");
  expect(await page.getByRole("status").getByText("go away").count()).toBe(0);
  await button("Keep the rules").click();

  // A publication between the two clicks does not change the number of the draft.
  const version = await shop.save([{ queries: ["shirt"], pin: products(2, 1) }]);
  await button("Bring version 1 back").click();
  await told("status", "The changes that nobody published go away");
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  await button("Confirm: bring version 1 back").click();
  await told("alert", "different person");
  await waitForVersions(4, 3, 2, 1);
  expect(await shop.draft()).toMatchObject({ version: 4, published: true });
});

it("tells that a version is on its way, and does not promise to stop it", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(3) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  await open(shop);
  let restores = 0;
  const released = Promise.withResolvers<void>();
  await page.route("**/restore", async (route) => {
    restores++;
    await released.promise;
    await route.continue();
  });
  await button("Bring version 1 back").click();
  await button("Confirm: bring version 1 back").click();
  await told("status", "Bringing version 1 back…");
  for (const name of ["Keep the rules", "Confirm: bring version 1 back"]) {
    expect(await button(name).getAttribute("aria-disabled"), name).toBe("true");
    await button(name).click({ force: true });
  }
  await told("status", "Bringing version 1 back…");
  released.resolve();
  await waitForVersions(3, 2, 1);
  expect(restores).toBe(1);
});

it("brings nothing back with a double click or a held key", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(3) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  await open(shop);
  const confirm = button("Confirm: bring version 1 back");
  // The server answers between the two clicks.
  await button("Bring version 1 back").dblclick({ delay: 150 });
  await confirm.waitFor();
  // On a narrow page, the second click can come to this button.
  await confirm.dispatchEvent("click", { detail: 2 });
  await sleep(300);
  await waitForVersions(2, 1);
  await confirm.click({ clickCount: 2 });
  await sleep(300);
  await waitForVersions(3, 2, 1);
  await button("Bring version 2 back").focus();
  await page.keyboard.down("Enter");
  await button("Confirm: bring version 2 back").waitFor();
  for (let repeats = 0; repeats < 3; repeats++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await sleep(300);
  await waitForVersions(3, 2, 1);
});

it("tells the times and the name of a rule", async () => {
  const shop = await newShop();
  const usual = { queries: ["shirt"], pin: products(2) };
  const sale = { queries: ["shirt"], startsAt: "2030-05-01T09:00:00Z", pin: products(1) };
  await shop.publish([sale, usual]);
  await shop.publish([{ ...sale, startsAt: "2030-05-02T09:00:00Z" }, usual]);
  await shop.publish([usual]);
  await shop.publish([{ ...usual, name: "Best" }]);
  await open(shop);
  await waitForVersions(4, 3, 2, 1);
  const from = (day: number) => `^“shirt” \\(from ${day} May 2030, \\d\\d:00\\): `;
  expect(await changesOf(1)).toEqual([
    expect.stringMatching(new RegExp(from(1))),
    "“shirt”: Pin has 1 more product.",
  ]);
  expect(await changesOf(2)).toEqual([
    expect.stringMatching(new RegExp(`${from(2)}Pin has 1 more product\\.$`)),
    expect.stringMatching(new RegExp(`${from(1)}the rule is gone\\.$`)),
  ]);
  expect(await changesOf(3)).toEqual([
    expect.stringMatching(new RegExp(`${from(2)}the rule is gone\\.$`)),
  ]);
  expect(await changesOf(4)).toEqual(["“shirt”: Its name is now “Best”."]);
});

it("tells why it does not know the changes of the oldest version", async () => {
  const shop = await newShop();
  const versions = Array.from({ length: 100 }, (_, place) => ({
    version: 200 - place,
    publishedAt: "2027-01-01T09:00:00.000Z",
    changedBy: [],
  }));
  await page.route("**/v1/rules/versions", (route) => route.fulfill({ json: { versions } }));
  await open(shop);
  await entry(101).getByText("Primrow keeps 100 versions").waitFor();
  expect(await entry(101).getByText("Changes", { exact: true }).count()).toBe(0);
  expect(await entry(102).getByText("Changes", { exact: true }).count()).toBe(1);
});

it("tells that a version is gone, at the first and at the second click", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(3) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  const of = (version: number) => ({
    version,
    publishedAt: "2027-01-01T09:00:00.000Z",
    changedBy: [],
  });
  let versions = [of(9), of(8), of(7)];
  await page.route("**/v1/rules/versions", (route) => route.fulfill({ json: { versions } }));
  await open(shop);
  await waitForVersions(9, 8, 7);
  const heading = page.getByRole("heading", { name: "History", exact: true });
  const isOnHeading = () => heading.evaluate((element) => element === document.activeElement);
  // The server keeps 100 versions. Each new one removes the oldest one.
  await button("Bring version 8 back").click();
  await button("Keep the rules").waitFor();
  versions = [of(10), of(9), of(8)];
  await button("Bring version 7 back").click();
  await page.getByRole("alert").getByText("Version 7 is gone").waitFor();
  await waitForVersions(10, 9, 8);
  expect(await button("Keep the rules").count()).toBe(0);
  await vi.waitFor(async () => expect(await isOnHeading()).toBe(true));

  await button("Bring version 8 back").click();
  // The page reads the list before it asks.
  await button("Confirm: bring version 8 back").waitFor();
  versions = [of(11), of(10), of(9)];
  await button("Confirm: bring version 8 back").click();
  await page.getByRole("alert").waitFor();
  await waitForVersions(11, 10, 9);
  await vi.waitFor(async () => expect(await isOnHeading()).toBe(true));
});

it("knows the work of a different view, and tells there when nothing came back", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(3) }]);
  await shop.save([{ queries: ["shirt"], pin: products(2) }]);
  await open(shop);
  await waitForVersions(1);
  const hold = async (address: string, end: (route: Route) => Promise<void>) => {
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(address, async (route) => {
      await released;
      await end(route);
    });
    return release;
  };
  const publish = await hold("**/v1/rules/publish", (route) => route.continue());
  await button("Synonyms and redirects").click();
  await button("Publish").click();
  await button("History").click();
  // Time for an answer without the new version.
  await sleep(500);
  publish();
  await waitForVersions(2, 1);

  const restore = await hold("**/restore", (route) => route.abort());
  await button("Bring version 1 back").click();
  await button("Confirm: bring version 1 back").click();
  await button("People and keys").click();
  await history().waitFor({ state: "detached" });
  restore();
  await told("alert", /“History”.*The server does not answer/);
});

it("lets a viewer read the history, and shows a failure of the server", async () => {
  const shop = await newShop();
  await shop.publish([{ queries: ["shirt"], pin: products(1) }]);
  await shop.publish([{ queries: ["shirt"], pin: products(2) }]);
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const answer = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; isYou: boolean }[] };
  const viewer = people.find(({ isYou }) => !isYou);
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  const changed = await server.asMerchant(shop.domain, `/v1/people/${viewer?.id}`, init);
  expect(changed.status).toBe(200);
  await page.setViewportSize({ width: 320, height: 640 });
  await open(shop, VIEWER);
  await waitForVersions(2, 1);
  expect(await history().getByRole("button").count()).toBe(0);
  expect(await changesOf(2)).toEqual(["“shirt”: Pin has 1 more product and 1 less."]);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(320);

  await page.route("**/v1/rules/versions/1", (route) => route.abort());
  await page.reload();
  await waitForVersions(2, 1);
  await entry(2).getByText("Changes", { exact: true }).click();
  await told("alert", "The server does not answer");
  await page.route("**/v1/rules/versions", (route) => route.abort());
  await page.reload();
  await told("alert", "The server does not answer");
});
