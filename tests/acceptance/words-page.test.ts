// UMA-308: a person makes the synonyms and the redirects on a page, in a real browser.
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildPages, openInShopify, prepareBusy, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

const WAIT = { timeout: 5000 };
/** Shoppers get a published change in less than 10 seconds. */
const IN_TIME = { timeout: 15_000, interval: 200 };
const VIEWER = "2";
const RULES = [{ queries: ["sofa"], pin: [gid("Product", 1)] }];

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

const button = (name: string | RegExp) => page.getByRole("button", { name });
const told = (role: "alert" | "status", text: string | RegExp) =>
  page.getByRole(role).filter({ hasText: text }).waitFor();
const section = (name: "Synonyms" | "Redirects") => page.getByRole("region", { name });
const field = (name: "Synonyms" | "Redirects", label: string) =>
  section(name).getByRole("textbox", { name: label });
const rowsOf = (name: "Synonyms" | "Redirects") =>
  section(name).getByRole("listitem").locator("span").allTextContents();
const waitForRows = (name: "Synonyms" | "Redirects", ...expected: string[]) =>
  vi.waitFor(async () => expect(await rowsOf(name)).toEqual(expected), WAIT);

async function newShop() {
  const shop = await installShop(server, shopify, `words-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [
      { id: 1, title: "Blue sofa" },
      { id: 2, title: "Red couch" },
      { id: 3, title: "Notebook" },
    ],
    collections: [],
  });
  await vi.waitFor(async () => expect((await shop.get("search")).total).toBe(3), IN_TIME);
  const draft = async () =>
    (await (await shop.send("GET", "rules/draft")).json()) as {
      version: number;
      published: boolean;
      rules: object[];
      synonyms?: object[];
      redirects?: object[];
    };
  const save = async (data: object) =>
    expect((await shop.send("PUT", "rules/draft", { rules: RULES, ...data })).status).toBe(200);
  const find = async (q: string) =>
    (await shop.get("search", { q })).products.map(({ id }) => Number(id.split("/").pop()));
  return { ...shop, draft, save, find };
}
/** Holds the requests of the page until the test releases them. */
async function hold(address: string, method: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(address, async (route) => {
    if (route.request().method() === method) await released;
    await route.continue();
  });
  return release;
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await button("Synonyms and redirects").click();
  await section("Synonyms").waitFor();
}

it("adds synonyms with the keyboard only, and a shopper finds more after the publication", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  await field("Synonyms", "Texts that mean the same").focus();
  await page.keyboard.type("sofa, couch ,");
  await page.keyboard.press("Enter");
  await waitForRows("Synonyms", "sofa = couch");
  // The person can write the next one immediately.
  const words = field("Synonyms", "Texts that mean the same");
  expect(await words.inputValue()).toBe("");
  expect(await words.evaluate((one) => one === document.activeElement)).toBe(true);

  await field("Synonyms", "A search for").fill("laptop");
  await field("Synonyms", "Also finds").fill("notebook, portable computer");
  await page.keyboard.press("Enter");
  await waitForRows("Synonyms", "sofa = couch", "laptop → notebook, portable computer");
  expect(await shop.draft()).toMatchObject({
    rules: RULES,
    synonyms: [
      { words: ["sofa", "couch"] },
      { from: ["laptop"], to: ["notebook", "portable computer"] },
    ],
  });
  expect(await shop.find("laptop"), "before the person publishes").toEqual([]);

  await page.getByText("Your store has changes that shoppers do not see").waitFor();
  await button("Publish").focus();
  await page.keyboard.press("Enter");
  await told("status", "Published");
  await vi.waitFor(async () => expect(await shop.find("laptop")).toEqual([3]), IN_TIME);
  expect((await shop.find("couch")).toSorted()).toEqual([1, 2]);
});

it("adds a redirect, and a shopper gets the page", async () => {
  const shop = await newShop();
  const synonyms = [{ words: ["sofa", "couch"] }];
  await shop.save({ synonyms });
  await open(shop);
  await field("Redirects", "Search texts").fill("delivery, shipping costs");
  await field("Redirects", "Page").fill("/pages/delivery");
  await section("Redirects").getByRole("button", { name: "Add" }).click();
  await waitForRows("Redirects", "delivery, shipping costs → /pages/delivery");
  const redirects = [{ queries: ["delivery", "shipping costs"], url: "/pages/delivery" }];
  expect(await shop.draft()).toMatchObject({ rules: RULES, synonyms, redirects });
  await button("Publish").click();
  await told("status", "Published");
  const pageOf = async (q: string) =>
    ((await shop.get("search", { q })) as { redirect?: string }).redirect;
  await vi.waitFor(
    async () => expect(await pageOf("Shipping costs")).toBe("/pages/delivery"),
    IN_TIME,
  );
});

it("removes synonyms and redirects", async () => {
  const shop = await newShop();
  await shop.save({
    synonyms: [{ words: ["sofa", "couch"] }, { from: ["laptop"], to: ["notebook"] }],
    redirects: [{ queries: ["delivery"], url: "/pages/delivery" }],
  });
  await open(shop);
  await button("Remove: sofa = couch").click();
  await waitForRows("Synonyms", "laptop → notebook");
  // The button went away. Without this, the next Tab key starts at the top of the page.
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  await vi.waitFor(async () => expect(await focused()).toBe("Synonyms"), WAIT);
  await button("Remove: delivery → /pages/delivery").click();
  await waitForRows("Redirects");
  const { rules, synonyms, redirects } = await shop.draft();
  expect({ rules, synonyms, redirects }).toEqual({
    rules: RULES,
    synonyms: [{ from: ["laptop"], to: ["notebook"] }],
    redirects: [],
  });
});

it("keeps the text of the person when the server refuses it", async () => {
  const shop = await newShop();
  await shop.save({ redirects: [{ queries: ["delivery"], url: "/pages/delivery" }] });
  await open(shop);
  const address = field("Redirects", "Page");
  await field("Redirects", "Search texts").fill("returns");
  await address.fill("javascript:alert(1)");
  await page.keyboard.press("Enter");
  await told("alert", 'must start with "/" or "https://"');
  // The name of the place in the request tells the person nothing.
  expect(await page.getByRole("alert").textContent()).not.toMatch(/redirects/);
  expect(await address.inputValue()).toBe("javascript:alert(1)");
  // The same text for a shopper cannot have two pages.
  await address.fill("/pages/returns");
  await field("Redirects", "Search texts").fill("Delivery");
  await page.keyboard.press("Enter");
  await told("alert", "two pages");
  await field("Redirects", "Search texts").fill("returns");
  await page.keyboard.press("Enter");
  await waitForRows("Redirects", "delivery → /pages/delivery", "returns → /pages/returns");
  expect(await page.getByRole("alert").count()).toBe(0);

  await field("Synonyms", "Texts that mean the same").fill("sofa");
  await page.keyboard.press("Enter");
  await told("alert", "two texts");
  expect((await shop.draft()).synonyms ?? []).toEqual([]);
});

it("keeps the next text when the person writes it during a save", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/rules/draft", async (route) => {
    if (route.request().method() === "PUT") await held;
    return route.continue();
  });
  const words = field("Synonyms", "Texts that mean the same");
  await words.fill("sofa, couch");
  await page.keyboard.press("Enter");
  await words.fill("hat, cap");
  release();
  await waitForRows("Synonyms", "sofa = couch");
  expect(await words.inputValue()).toBe("hat, cap");
  await page.keyboard.press("Enter");
  await waitForRows("Synonyms", "sofa = couch", "hat = cap");
});

it("asks the person before the page closes with a text that is not saved", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  const questions: string[] = [];
  page.on("dialog", async (dialog) => {
    questions.push(dialog.type());
    await dialog.dismiss();
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/rules/draft", async (route) => {
    await held;
    await route.continue();
  });
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await page.keyboard.press("Enter");
  // The person stays on the page.
  await page.evaluate(() => location.reload());
  await vi.waitFor(() => expect(questions).toEqual(["beforeunload"]), WAIT);
  release();
  await waitForRows("Synonyms", "sofa = couch");
  await page.reload();
  await waitForRows("Synonyms", "sofa = couch");
  expect(questions).toHaveLength(1);
});

it("publishes nothing when the save before it failed", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  await open(shop);
  await waitForRows("Synonyms", "sofa = couch");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/rules/draft", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    await held;
    await route.abort();
  });
  await button("Remove: sofa = couch").click();
  await button("Publish").click();
  const read = page.waitForResponse((response) => response.url().endsWith("/v1/rules/draft"));
  release();
  await read;
  await told("alert", "The server does not answer");
  // Time for the request that must not occur.
  await sleep(300);
  const { published, synonyms } = await shop.draft();
  expect({ published, synonyms }).toEqual({
    published: false,
    synonyms: [{ words: ["sofa", "couch"] }],
  });
});

it.each([
  ["is busy", { status: 503, json: { error: "The service is busy. Try again later." } }],
  ["has too many requests", { status: 429, json: { error: "Too many requests" } }],
])("tells that a change is lost when the server %s", async (_, refusal) => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  await open(shop);
  await waitForRows("Synonyms", "sofa = couch");
  await page.route("**/v1/rules/draft", (route) =>
    route.request().method() === "PUT" ? route.fulfill(refusal) : route.continue(),
  );
  await button("Remove: sofa = couch").click();
  // The server gives some reasons without a full stop.
  await told("alert", `${refusal.json.error.replace(/\.$/, "")}. Your last changes can be lost.`);
  await waitForRows("Synonyms", "sofa = couch");
});

it("tells that a change can be lost when the answer is broken", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  await open(shop);
  await waitForRows("Synonyms", "sofa = couch");
  await page.route("**/v1/rules/draft", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 200, contentType: "application/json", body: '{"version":' })
      : route.continue(),
  );
  await button("Remove: sofa = couch").click();
  await told("alert", "The server gave no answer. Your last changes can be lost.");
});

it("does not speak about lost changes after a publication that failed", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  await open(shop);
  await waitForRows("Synonyms", "sofa = couch");
  await page.route("**/v1/rules/publish", (route) =>
    route.fulfill({ status: 503, json: { error: "The service is busy. Try again later." } }),
  );
  await button("Publish").click();
  await told("alert", /^The service is busy\. Try again later\.$/);
});

it("does not speak about lost changes when the server refuses only the text", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  await open(shop);
  await waitForRows("Synonyms", "sofa = couch");
  await page.route("**/v1/rules/draft", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 400, json: { error: "synonyms.0: This is not correct" } })
      : route.continue(),
  );
  await button("Remove: sofa = couch").click();
  await told("alert", /^This is not correct$/);
});

it("saves and publishes nothing over the change of a different person", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  await field("Synonyms", "Texts that mean the same").waitFor();
  await shop.save({ synonyms: [{ words: ["hat", "cap"] }] });
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await page.keyboard.press("Enter");
  await told("alert", "different person");
  await waitForRows("Synonyms", "hat = cap");
  // The text is still in the field, so the person can do it again.
  await page.keyboard.press("Enter");
  await waitForRows("Synonyms", "hat = cap", "sofa = couch");

  await shop.save({ synonyms: [{ words: ["shoe", "boot"] }] });
  await button("Publish").click();
  await told("alert", "different person");
  await waitForRows("Synonyms", "shoe = boot");
  expect((await shop.draft()).published).toBe(false);
});

it("tells about a lost change also when the page shows a different alert", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  const release = await hold("**/v1/rules/draft", "PUT");
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await page.keyboard.press("Enter");
  await field("Synonyms", "Texts that mean the same").fill("hat");
  await page.keyboard.press("Enter");
  await told("alert", "Write two texts or more");
  await shop.save({ synonyms: [{ words: ["cap", "beanie"] }] });
  release();
  await told("alert", "your last changes are not saved");
  expect(await page.getByRole("alert").count()).toBe(1);
});

it("shows the draft of a different person and the alert before the next click", async () => {
  const shop = await newShop();
  await shop.save({});
  const makeBusy = await prepareBusy(page);
  await open(shop);
  await field("Synonyms", "Texts that mean the same").waitFor();
  await shop.save({ synonyms: [{ words: ["hat", "cap"] }] });
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await makeBusy();
  const answered = page.waitForResponse(
    (answer) => answer.url().endsWith("/rules/draft") && answer.request().method() === "GET",
  );
  await page.keyboard.press("Enter");
  await (await answered).finished();
  await sleep(200);
  // Without a wait, because “Publish” sends this draft from now on.
  expect(await rowsOf("Synonyms")).toEqual(["hat = cap"]);
  expect(await page.getByRole("alert").allTextContents()).toEqual([
    expect.stringContaining("different person"),
  ]);
});

it("shows the draft of a different person that comes after a publication before the next click", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  const makeBusy = await prepareBusy(page);
  await open(shop);
  await waitForRows("Synonyms", "sofa = couch");
  const release = await hold("**/v1/rules/draft", "GET");
  const published = page.waitForResponse("**/v1/rules/publish");
  await button("Publish").click();
  await published;
  // No alert comes, because the publication was correct.
  await shop.save({ synonyms: [{ words: ["hat", "cap"] }] });
  await makeBusy();
  const answered = page.waitForResponse("**/v1/rules/draft");
  release();
  await (await answered).finished();
  await sleep(200);
  expect(await rowsOf("Synonyms")).toEqual(["hat = cap"]);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("publishes only the changes before the button", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  await field("Synonyms", "Texts that mean the same").waitFor();
  const release = await hold("**/v1/rules/draft", "PUT");
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await page.keyboard.press("Enter");
  await button("Publish").click();
  await field("Redirects", "Search texts").fill("returns");
  await field("Redirects", "Page").fill("/pages/returns");
  await page.keyboard.press("Enter");
  release();
  await waitForRows("Redirects", "returns → /pages/returns");
  await vi.waitFor(async () => expect(await shop.find("sofa")).toEqual([1, 2]), IN_TIME);
  expect((await shop.draft()).published).toBe(false);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("publishes two times without a wait, and asks before the page closes only until all is complete", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["shoe", "boot"] }] });
  await open(shop);
  await waitForRows("Synonyms", "shoe = boot");
  const questions: string[] = [];
  page.on("dialog", async (dialog) => {
    questions.push(dialog.type());
    await dialog.dismiss();
  });
  const releaseFirst = await hold("**/v1/rules/publish", "POST");
  const release = await hold("**/v1/rules/draft", "PUT");
  await button("Publish").click();
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await page.keyboard.press("Enter");
  await button("Publish").click();
  releaseFirst();
  // The first publication is complete, and the save waits.
  await vi.waitFor(async () => expect((await shop.draft()).published).toBe(true), WAIT);
  await sleep(300);
  await page.evaluate(() => location.reload());
  await vi.waitFor(() => expect(questions).toEqual(["beforeunload"]), WAIT);
  release();
  await vi.waitFor(async () => {
    const { published, synonyms } = await shop.draft();
    expect({ published, count: synonyms?.length }).toEqual({ published: true, count: 2 });
  }, WAIT);
  await told("status", "Published");
  expect(await page.getByRole("alert").count()).toBe(0);
  const releaseRead = await hold("**/v1/rules/draft", "GET");
  await button("Remove: sofa = couch").click();
  await waitForRows("Synonyms", "shoe = boot");
  const answer = page.waitForResponse("**/v1/rules/publish");
  await button("Publish").click();
  await answer;
  await sleep(100);
  // The page only reads now, so the browser does not ask.
  await page.reload();
  releaseRead();
  expect(questions).toHaveLength(1);
});

// In each case, the page reads the change of the other person while the second "Publish" waits.
it.each([
  ["the server refused the first publication", "**/v1/rules/publish", "POST", false],
  ["the first publication is complete", "**/v1/rules/draft", "GET", true],
])(
  "publishes no change that the person did not see, when %s",
  async (_, address, method, isDone) => {
    const shop = await newShop();
    await shop.save({ synonyms: [{ words: ["shoe", "boot"] }] });
    await open(shop);
    await waitForRows("Synonyms", "shoe = boot");
    const theirs = { synonyms: [{ words: ["hat", "cap"] }] };
    if (!isDone) await shop.save(theirs);
    const release = await hold(address, method);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/v1/rules/publish")) requests.push(request.method());
    });
    const first = isDone && page.waitForResponse("**/v1/rules/publish");
    await button("Publish").click();
    await first;
    if (isDone) await shop.save(theirs);
    await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
    await page.keyboard.press("Enter");
    await button("Publish").click();
    release();
    // The own change stays in the draft.
    await waitForRows("Synonyms", "hat = cap", "sofa = couch");
    await told("alert", "different person");
    // Time for the request that must not occur.
    await sleep(300);
    expect(requests).toHaveLength(1);
    expect((await shop.draft()).published).toBe(false);
  },
);

it("removes one entry with a double click, and not the entry that takes its place", async () => {
  const shop = await newShop();
  const synonyms = ["sofa couch", "hat cap", "coat jacket"].map((one) => ({
    words: one.split(" "),
  }));
  await shop.save({ synonyms });
  await open(shop);
  // The mouse does not scroll, and each entry must be in the window.
  await page.setViewportSize({ width: 1280, height: 1400 });
  const box = await button("Remove: hat = cap").boundingBox();
  if (!box) throw new Error("The button is not on the page");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(x, y);
  // The server can answer between the two clicks.
  await waitForRows("Synonyms", "sofa = couch", "coat = jacket");
  // "click" would send the first click of the pair again.
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await sleep(500);
  expect((await shop.draft()).synonyms).toEqual([synonyms[0], synonyms[2]]);
});

it("does not publish with the end of a double click on a different button", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  await open(shop);
  // The page becomes shorter after "Remove", and "Publish" can come below the mouse.
  await button("Publish").dispatchEvent("click", { detail: 2 });
  await sleep(300);
  expect((await shop.draft()).published).toBe(false);
  await button("Publish").dblclick();
  await vi.waitFor(async () => expect((await shop.draft()).published).toBe(true), WAIT);
});

it("removes the correct one of two entries with the same text on the page", async () => {
  const shop = await newShop();
  const [first, second] = [{ words: ["a = b", "c"] }, { words: ["a", "b = c"] }];
  await shop.save({ synonyms: [first, second] });
  await open(shop);
  await button("Remove: a = b = c").nth(1).click();
  await waitForRows("Synonyms", "a = b = c");
  expect((await shop.draft()).synonyms).toEqual([first]);
});

it("adds one entry when the person selects “Add” two times", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  const release = await hold("**/v1/rules/draft", "PUT");
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  release();
  await waitForRows("Synonyms", "sofa = couch");
  await sleep(300);
  expect((await shop.draft()).synonyms).toHaveLength(1);
});

it("keeps a comma in a number, and tells the limits in clear words", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  const words = field("Synonyms", "Texts that mean the same");
  await words.fill("1,5 Liter,Magnum");
  await page.keyboard.press("Enter");
  await waitForRows("Synonyms", "1,5 Liter = Magnum");
  expect((await shop.draft()).synonyms).toEqual([{ words: ["1,5 Liter", "Magnum"] }]);
  await words.fill(`sofa, ${"a".repeat(101)}`);
  await page.keyboard.press("Enter");
  await told("alert", "100 characters at most");
  await words.fill("a, b, c, d, e, f, g, h, i, j, k, l");
  await page.keyboard.press("Enter");
  await told("alert", "11 texts at most");
  // A redirect can have more.
  const queries = Array.from({ length: 50 }, (_, place) => `text ${place}`);
  await field("Redirects", "Search texts").fill([...queries, "one more"].join(", "));
  await field("Redirects", "Page").fill("/pages/delivery");
  await page.keyboard.press("Enter");
  await told("alert", "50 texts at most");
  await field("Redirects", "Search texts").fill(queries.join(", "));
  await page.keyboard.press("Enter");
  await vi.waitFor(async () => expect(await rowsOf("Redirects")).toHaveLength(1), WAIT);
});

it.each([409, 500])(
  "publishes nothing while the page reads the draft after a %i",
  async (status) => {
    const shop = await newShop();
    await shop.save({});
    await open(shop);
    const words = field("Synonyms", "Texts that mean the same");
    await words.waitFor();
    const theirs = [{ words: ["hat", "cap"] }];
    if (status === 409) await shop.save({ synonyms: theirs });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let isReading = false;
    let hasFailed = false;
    await page.route("**/v1/rules/draft", async (route) => {
      const isSave = route.request().method() === "PUT";
      if (isSave && status === 500 && !hasFailed) {
        hasFailed = true;
        return route.fulfill({ status, json: { error: "A fault" } });
      }
      if (!isSave) {
        isReading = true;
        await held;
      }
      return route.continue();
    });
    await words.fill("sofa, couch");
    await page.keyboard.press("Enter");
    await vi.waitFor(() => expect(isReading).toBe(true), WAIT);
    // The page does not show yet that the save failed.
    await words.fill("coat, jacket");
    await page.keyboard.press("Enter");
    await button("Publish").click();
    release();
    await told("alert", status === 409 ? "different person" : "A fault");
    await sleep(300);
    const { published, synonyms = [] } = await shop.draft();
    expect({ published, synonyms }).toEqual({
      published: false,
      synonyms: status === 409 ? theirs : [],
    });
    expect(await words.inputValue()).toBe("coat, jacket");

    // Nothing waits now, so the browser does not ask.
    const questions: string[] = [];
    page.on("dialog", async (dialog) => {
      questions.push(dialog.type());
      await dialog.accept();
    });
    await page.reload();
    await section("Synonyms").waitFor();
    expect(questions).toEqual([]);
  },
);

it("tells that a change failed when the person already sees a different view", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  await field("Synonyms", "Texts that mean the same").waitFor();
  const release = await hold("**/v1/rules/draft", "PUT");
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await page.keyboard.press("Enter");
  await shop.save({ synonyms: [{ words: ["hat", "cap"] }] });
  await button("People and keys").click();
  await page.getByRole("region", { name: "Synonyms" }).waitFor({ state: "detached" });
  release();
  await told("alert", /“Synonyms and redirects”.*different person/);
  await button("Synonyms and redirects").click();
  await waitForRows("Synonyms", "hat = cap");
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("waits for the own save of a different view, and does not call it a different person", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  await field("Synonyms", "Texts that mean the same").waitFor();
  const release = await hold("**/v1/rules/draft", "PUT");
  await field("Synonyms", "Texts that mean the same").fill("sofa, couch");
  await page.keyboard.press("Enter");
  await button("People and keys").click();
  await button("Synonyms and redirects").click();
  // Time for an answer with the old draft.
  await sleep(500);
  release();
  await waitForRows("Synonyms", "sofa = couch");
  await field("Synonyms", "Texts that mean the same").fill("hat, cap");
  await page.keyboard.press("Enter");
  await waitForRows("Synonyms", "sofa = couch", "hat = cap");
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("lets a viewer see all and change nothing", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const answer = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; isYou: boolean }[] };
  const viewer = people.find(({ isYou }) => !isYou);
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  const changed = await server.asMerchant(shop.domain, `/v1/people/${viewer?.id}`, init);
  expect(changed.status).toBe(200);
  // The list of the first steps has its own test.
  await server.asMerchant(shop.domain, "/shopify/first-steps", { method: "DELETE" }, VIEWER);
  await open(shop, VIEWER);
  await waitForRows("Synonyms", "sofa = couch");
  await section("Redirects").getByText("no redirects").waitFor();
  const menu = page.getByRole("navigation");
  for (const role of ["button", "textbox"] as const) {
    expect(await page.getByRole(role).count(), role).toBe(await menu.getByRole(role).count());
  }
});
