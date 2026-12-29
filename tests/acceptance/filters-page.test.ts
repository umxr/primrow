// UMA-308: a person selects the filters of the storefront on a page, in a real browser.
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildPages, openInShopify, prepareBusy, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";

const WAIT = { timeout: 5000 };
/** Shoppers get a change in less than 10 seconds. */
const IN_TIME = { timeout: 15_000, interval: 200 };
const VIEWER = "2";
const COLOR = "option.Color";
const BLUE = { value: "Blue", labels: { fr: "Bleu" }, values: ["Navy", "Sky"] };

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
const rows = () => page.getByRole("list", { name: "Filters" }).locator("> li");
const names = () => rows().getByRole("heading").allTextContents();
const waitForNames = (...expected: string[]) =>
  vi.waitFor(async () => expect(await names()).toEqual(expected), WAIT);
const another = () => page.getByRole("combobox", { name: "Add a filter" });
const groupsOf = (filter: string) => page.getByText(new RegExp(`^Groups of ${filter}`));
const group = (name: string) => page.getByRole("group", { name, exact: true });
const nameField = (inGroup = group("New group")) =>
  inGroup.getByRole("textbox", { name: "Name", exact: true });
const valueField = (inGroup: ReturnType<typeof group>) =>
  inGroup.getByRole("combobox", { name: "Value" });
/** The values that the browser proposes. */
const proposed = (inGroup: ReturnType<typeof group>) =>
  valueField(inGroup).evaluate((field) =>
    [...((field as HTMLInputElement).list?.options ?? [])].map(({ value }) => value).sort(),
  );

async function newShop() {
  const color = { name: "Color" };
  const shop = await installShop(server, shopify, `filters-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [
      {
        id: 1,
        title: "Shirt",
        vendor: "Marlow",
        option: color,
        variants: [{ value: "Navy", price: 10 }],
      },
      {
        id: 2,
        title: "Hat",
        vendor: "Marlow",
        option: color,
        variants: [{ value: "Sky", price: 10 }],
      },
      {
        id: 3,
        title: "Belt",
        vendor: "Northfell",
        option: color,
        variants: [{ value: "Red", price: 10 }],
      },
    ],
    collections: [],
  });
  await vi.waitFor(async () => expect((await shop.get("search")).total).toBe(3), IN_TIME);
  const saved = async () =>
    (await (await shop.send("GET", "filters")).json()) as { version: number; filters: object[] };
  const save = async (...filters: object[]) =>
    expect((await shop.send("PUT", "filters", { filters })).status).toBe(200);
  /** The filters that a shopper gets, with their values. */
  const forShopper = async () =>
    ((await shop.get("search", { count: "store" })).filters ?? []).map(
      ({ filter, values = [] }) => [
        filter.replace("filter.", ""),
        ...values.map(({ value }) => value).sort(),
      ],
    );
  return { ...shop, saved, save, forShopper };
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await button("Filters").click();
  await page.getByRole("region", { name: "Filters" }).waitFor();
}
/** Holds the requests of the page for the filters until the test releases them. */
async function hold(method: "GET" | "PUT") {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/filters", async (route) => {
    if (route.request().method() === method) await released;
    await route.continue();
  });
  return release;
}
function countQuestions() {
  const questions: string[] = [];
  page.on("dialog", async (dialog) => {
    questions.push(dialog.type());
    await dialog.dismiss();
  });
  return questions;
}

it("selects filters and their order with the keyboard only, and shoppers get them", async () => {
  const shop = await newShop();
  await open(shop);
  await page.getByText("Your store has no filters.").waitFor();
  const add = async (label: string) => {
    await another().focus();
    // The browser selects the entry that starts with these letters.
    await page.keyboard.type(label);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
  };
  await add("Vendor");
  await add("Price");
  await add("Color");
  await waitForNames("Vendor", "Price", "Color");
  // A filter can be there only one time.
  expect(await another().locator("option").allTextContents()).not.toContain("Vendor");

  await button("Move Color earlier").focus();
  await page.keyboard.press("Enter");
  await waitForNames("Vendor", "Color", "Price");
  await page.keyboard.press("Enter");
  await waitForNames("Color", "Vendor", "Price");
  await button("Move Color later").focus();
  await page.keyboard.press("Enter");
  await waitForNames("Vendor", "Color", "Price");
  // The button keeps the focus, so the person can use it again.
  await page.keyboard.press("Enter");
  await waitForNames("Vendor", "Price", "Color");

  await told("status", "not saved");
  expect((await shop.saved()).filters).toEqual([]);
  await button("Save").focus();
  await page.keyboard.press("Enter");
  await told("status", /^Saved/);
  await vi.waitFor(async () => {
    const filters = (await shop.forShopper()).map(([name]) => name);
    expect(filters).toEqual(["vendor", "price", COLOR]);
  }, IN_TIME);
});

it("puts values into a group, and proposes only the values without a group", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR });
  await open(shop);
  await groupsOf("Color").click();
  await button("Add a group to Color").click();
  // The person can write the name immediately.
  await page.keyboard.type("Blue");
  const blue = group("Blue");
  await vi.waitFor(async () => expect(await proposed(blue)).toEqual(["Navy", "Red", "Sky"]), WAIT);
  await valueField(blue).fill("Navy");
  await page.keyboard.press("Enter");
  // The field is ready for the next value.
  await page.keyboard.type("Sky");
  await page.keyboard.press("Enter");
  await button("Remove Sky from Blue").waitFor();
  await button("Add a group to Color").click();
  expect(await proposed(group("New group"))).toEqual(["Red"]);
  // A product with the name of the group as its value is already in the group.
  await nameField().fill("Red");
  expect(await proposed(group("Red"))).toEqual([]);
  await button("Remove the group Red").click();

  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([
    { name: COLOR, groups: [{ value: "Blue", values: ["Navy", "Sky"] }] },
  ]);
  await vi.waitFor(
    async () => expect(await shop.forShopper()).toEqual([[COLOR, "Blue", "Red"]]),
    IN_TIME,
  );
});

it("changes and removes groups, and keeps the names in other languages", async () => {
  const shop = await newShop();
  const red = { value: "Red", values: ["Red"] };
  await shop.save({ name: "vendor" }, { name: COLOR, groups: [BLUE, red] });
  await open(shop);
  await groupsOf("Color").click();
  await button("Remove Sky from Blue").click();
  await nameField(group("Blue")).fill("Dark blue");
  const blue = group("Dark blue");
  await blue.getByRole("textbox", { name: "Language", exact: true }).fill("de");
  await blue.getByRole("textbox", { name: "Name in this language" }).fill("Dunkelblau");
  await page.keyboard.press("Enter");
  await button("Remove de: Dunkelblau from Dark blue").waitFor();
  await button("Remove the group Red").click();
  await button("Remove Vendor").click();
  await waitForNames("Color");
  await button("Save").click();
  await told("status", /^Saved/);
  const labels = { fr: "Bleu", de: "Dunkelblau" };
  expect((await shop.saved()).filters).toEqual([
    { name: COLOR, groups: [{ value: "Dark blue", labels, values: ["Navy"] }] },
  ]);
  await button("Remove fr: Bleu from Dark blue").click();
  await button("Remove de: Dunkelblau from Dark blue").click();
  await button("Remove the group Dark blue").click();
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([{ name: COLOR }]);
});

it("does not save a group that is not complete, and tells which one", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR });
  await open(shop);
  await groupsOf("Color").click();
  await button("Add a group to Color").click();
  await button("Save").click();
  await told("alert", "A group of “Color” has no name.");
  await nameField().fill("Blue");
  await button("Save").click();
  await told("alert", "The group “Blue” of “Color” has no value.");
  expect(await shop.saved()).toEqual({ version: 1, filters: [{ name: COLOR }] });
  // The person wrote a value, but did not add it. The alert goes away, and the click must operate.
  await valueField(group("Blue")).fill("Navy");
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([
    { name: COLOR, groups: [{ value: "Blue", values: ["Navy"] }] },
  ]);
});

it("keeps the work of the person when a different person saved, and overwrites nothing", async () => {
  const shop = await newShop();
  await open(shop);
  await another().selectOption("Price");
  await button("Add").click();
  await shop.save({ name: "vendor" });
  // Also when the page reads the filters again.
  await button("People and keys").click();
  await button("Filters").click();
  await button("Save").click();
  await told("alert", "different person");
  await waitForNames("Price");
  expect((await shop.saved()).filters).toEqual([{ name: "vendor" }]);
  await button("Discard").click();
  await waitForNames("Vendor");
  expect(await page.getByRole("alert").count()).toBe(0);
  await another().selectOption("Price");
  await button("Add").click();
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([{ name: "vendor" }, { name: "price" }]);
});

it("keeps the changes on a different view, and asks before the page closes", async () => {
  const shop = await newShop();
  await open(shop);
  const questions = countQuestions();
  await another().selectOption("Price");
  await button("Add").click();
  await button("People and keys").click();
  await page.evaluate(() => location.reload());
  await vi.waitFor(() => expect(questions).toEqual(["beforeunload"]), WAIT);
  // These changes wait for the person, so the other views must not wait for them.
  await button("Synonyms and redirects").click();
  await page.getByRole("textbox", { name: "Texts that mean the same" }).waitFor();
  await button("Merchandising").click();
  await page.getByRole("searchbox", { name: "Find a collection" }).waitFor();
  await page.getByRole("searchbox", { name: "Search text" }).fill("shirt");
  await page.keyboard.press("Enter");
  await page.getByRole("list", { name: "Products" }).getByRole("listitem").waitFor();
  await button("Filters").click();
  await waitForNames("Price");
  await button("Discard").click();
  await page.getByText("Your store has no filters.").waitFor();
  await page.reload();
  await page.getByText("Your store has no filters.").waitFor();
  expect(questions).toHaveLength(1);
});

it("saves again after a failure, and keeps a change that the person makes during a save", async () => {
  const shop = await newShop();
  await open(shop);
  await another().selectOption("Price");
  await button("Add").click();
  await page.route("**/v1/filters", (route) => route.abort());
  await button("Save").click();
  await told("alert", "The server does not answer");
  await waitForNames("Price");
  await page.unroute("**/v1/filters");

  const release = await hold("PUT");
  await button("Save").click();
  await another().selectOption("Vendor");
  await button("Add").click();
  release();
  await vi.waitFor(async () => expect((await shop.saved()).version).toBe(1), WAIT);
  expect((await shop.saved()).filters).toEqual([{ name: "price" }]);
  await waitForNames("Price", "Vendor");
  await told("status", "not saved");
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([{ name: "price" }, { name: "vendor" }]);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("tells on a different view that the filters are not saved", async () => {
  const shop = await newShop();
  await open(shop);
  await another().selectOption("Price");
  await button("Add").click();
  const release = await hold("PUT");
  await button("Save").click();
  await shop.save({ name: "vendor" });
  await button("People and keys").click();
  release();
  await told("alert", /“Filters”.*different person/);
  await button("Filters").click();
  await waitForNames("Price");
  await vi.waitFor(async () => expect(await page.getByRole("alert").count()).toBe(1), WAIT);
});

it("removes one filter, group or value with a double click", async () => {
  const shop = await newShop();
  const green = { value: "Green", values: ["Olive", "Mint", "Lime"] };
  await shop.save({ name: "vendor" }, { name: COLOR, groups: [BLUE, green] }, { name: "price" });
  await open(shop);
  await button("Remove Vendor").dblclick();
  await waitForNames("Color", "Price");
  await groupsOf("Color").click();
  await button("Remove Olive from Green").dblclick();
  await group("Green").getByText("Mint", { exact: true }).waitFor();
  expect(await group("Green").getByRole("listitem").allTextContents()).toHaveLength(2);
  await button("Remove the group Blue").dblclick();
  await group("Blue").waitFor({ state: "detached" });
  await group("Green").waitFor();
  await waitForNames("Color", "Price");
});

it("does not save or discard with the end of a double click on a different button", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  const { version } = await shop.saved();
  await open(shop);
  await button("Remove Vendor").click();
  await waitForNames("Price");
  // The page becomes shorter after the first click, and these buttons can come below the mouse.
  for (const name of ["Discard", "Save"]) {
    await button(name).dispatchEvent("click", { detail: 2 });
    await sleep(200);
    expect(await names(), name).toEqual(["Price"]);
    expect((await shop.saved()).version, name).toBe(version);
  }
  await button("Save").dblclick();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([{ name: "price" }]);
});

it("keeps a text in its own group when the person removes the group before it", async () => {
  const shop = await newShop();
  const red = { value: "Red", labels: { fr: "Rouge" }, values: ["Red"] };
  await shop.save({ name: COLOR, groups: [BLUE, red] });
  await open(shop);
  await groupsOf("Color").click();
  await valueField(group("Blue")).fill("Crimson");
  await valueField(group("Red")).fill("Ruby");
  await button("Remove the group Blue").click();
  await group("Blue").waitFor({ state: "detached" });
  expect(await valueField(group("Red")).inputValue()).toBe("Ruby");
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([
    { name: COLOR, groups: [{ ...red, values: ["Red", "Ruby"] }] },
  ]);
});

it("protects a text that the person did not add", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR, groups: [BLUE] });
  await open(shop);
  const questions = countQuestions();
  await groupsOf("Color").click();
  await valueField(group("Blue")).fill("Red");
  await told("status", "not saved");
  expect(await button("Save").getAttribute("aria-disabled")).toBe("false");
  await page.evaluate(() => location.reload());
  await vi.waitFor(() => expect(questions).toEqual(["beforeunload"]), WAIT);
  await button("Discard").click();
  await told("status", /^Saved/);
  expect(await valueField(group("Blue")).inputValue()).toBe("");
  await valueField(group("Blue")).fill("Red");
  await page.keyboard.press("Enter");
  await button("Remove Red from Blue").waitFor();
  await button("Save").click();
  await told("status", /^Saved/);
  // The browser does not ask now.
  await page.reload();
  await waitForNames("Color");
  expect(questions).toHaveLength(1);
});

it("discards only the changes before the button, also with a slow or no answer", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR });
  await open(shop);
  await waitForNames("Color");
  await button("Remove Color").click();
  await waitForNames();
  const release = await hold("GET");
  await button("Discard").click();
  await waitForNames("Color");
  await another().selectOption("Price");
  await button("Add").click();
  await waitForNames("Color", "Price");
  release();
  await sleep(300);
  await waitForNames("Color", "Price");
  await told("status", "not saved");
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([{ name: COLOR }, { name: "price" }]);
});

it("saves one time, and does not discard what it already sends", async () => {
  const shop = await newShop();
  await open(shop);
  await another().selectOption("Price");
  await button("Add").click();
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "PUT") saves++;
  });
  const release = await hold("PUT");
  await button("Save").click();
  await told("status", "Saving");
  for (const name of ["Save", "Discard"]) {
    expect(await button(name).getAttribute("aria-disabled"), name).toBe("true");
    await button(name).click({ force: true });
  }
  await waitForNames("Price");
  release();
  await told("status", /^Saved/);
  expect(saves).toBe(1);
  await waitForNames("Price");
  expect((await shop.saved()).filters).toEqual([{ name: "price" }]);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("does not lose a change during a save that brings the old filters back", async () => {
  const shop = await newShop();
  const filters = [{ name: "vendor" }, { name: "price" }];
  await shop.save(...filters);
  await open(shop);
  await button("Move Price earlier").click();
  const release = await hold("PUT");
  await button("Save").click();
  await button("Move Price later").click();
  release();
  await told("status", "not saved");
  await waitForNames("Vendor", "Price");
  expect((await shop.saved()).filters).toEqual(filters.toReversed());
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual(filters);
});

it("does not tell that it is saved when a different person saved and the change goes back", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await button("Move Vendor later").click();
  await shop.save({ name: "tag" });
  // The page can also not read the newest filters after the refusal.
  const release = await hold("GET");
  await button("Save").click();
  await told("alert", "different person");
  await button("Move Vendor earlier").click();
  await waitForNames("Vendor", "Price");
  await told("status", "not saved");
  expect(await button("Save").getAttribute("aria-disabled")).toBe("false");
  await button("Discard").click();
  await told("status", "Reading the newest filters");
  release();
  await waitForNames("Tag");
  await told("status", /^Saved/);
});

it("does not tell that it is saved when the answer of a save is lost", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await button("Move Vendor later").click();
  await page.route("**/v1/filters", async (route) => {
    if (route.request().method() === "PUT") await route.fetch();
    await route.abort();
  });
  await button("Save").click();
  await told("alert", "The server does not answer");
  expect((await shop.saved()).filters).toEqual([{ name: "price" }, { name: "vendor" }]);
  await button("Move Vendor earlier").click();
  await waitForNames("Vendor", "Price");
  await told("status", "not saved");
  await page.unroute("**/v1/filters");
  await button("Discard").click();
  await waitForNames("Price", "Vendor");
  await told("status", /^Saved/);
  // The page knows the state again, so a move and its opposite are no change.
  await button("Move Vendor earlier").click();
  await told("status", "not saved");
  await button("Move Vendor later").click();
  await told("status", /^Saved/);
});

it("tells what to do when the filters are too large for the server", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await button("Move Vendor later").click();
  await page.route("**/v1/filters", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 413, json: { error: "The request is too large" } })
      : route.continue(),
  );
  await button("Save").click();
  await told("alert", /too large.*Remove some values, groups or names in other languages/);
  await told("status", "not saved");
});

it("does not trust an answer from before the failure of a save", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await waitForNames("Vendor", "Price");
  const late = Promise.withResolvers<void>();
  await page.route("**/v1/filters", async (route) => {
    const response = await route.fetch();
    if (route.request().method() === "PUT") return route.abort();
    await late.promise;
    await route.fulfill({ response });
  });
  // The server answers this question before the save, but the answer comes after it.
  await button("People and keys").click();
  const isAsked = page.waitForRequest("**/v1/filters");
  await button("Filters").click();
  await isAsked;
  await sleep(300);
  await button("Move Vendor later").click();
  await button("Save").click();
  await told("alert", "The server does not answer");
  late.resolve();
  await sleep(300);
  await button("Move Vendor earlier").click();
  await told("status", "not saved");
});

it("reads the filters again after a read that failed, and then forgets the alert", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await waitForNames("Vendor", "Price");
  const late = Promise.withResolvers<void>();
  let reads = 0;
  await page.route("**/v1/filters", async (route) => {
    if (route.request().method() === "PUT" || ++reads > 1) return route.abort();
    const response = await route.fetch();
    await late.promise;
    await route.fulfill({ response });
  });
  // This read starts before the failure of the save, and its answer comes after it.
  await button("People and keys").click();
  const isAsked = page.waitForRequest("**/v1/filters");
  await button("Filters").click();
  await isAsked;
  await button("Move Vendor later").click();
  await button("Save").click();
  await told("alert", "The server does not answer");
  await button("Discard").click();
  await vi.waitFor(() => expect(reads).toBe(2), WAIT);
  await told("alert", "The server does not answer");
  late.resolve();
  await sleep(300);
  expect(await page.getByRole("alert").count()).toBe(1);
  // The person can try again.
  expect(await button("Discard").getAttribute("aria-disabled")).toBe("false");
  expect(await button("Save").getAttribute("aria-disabled")).toBe("true");
  await page.unroute("**/v1/filters");
  await button("Discard").click();
  await told("status", /^Saved/);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("forgets the alert of a read after a good save", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await button("Move Vendor later").click();
  await page.route("**/v1/filters", (route) => route.abort());
  await button("Discard").click();
  await told("alert", "The server does not answer");
  await page.unroute("**/v1/filters");
  await button("Move Vendor later").click();
  await button("Save").click();
  await told("status", /^Saved/);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("has nothing to save when a different person saved the same filters", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await another().selectOption("Tag");
  await button("Add").click();
  await shop.save({ name: "price" }, { name: "vendor" }, { name: "tag" });
  await button("People and keys").click();
  const isRead = page.waitForResponse("**/v1/filters");
  await button("Filters").click();
  await isRead;
  await told("status", "not saved");
  await button("Move Vendor later").click();
  await waitForNames("Price", "Vendor", "Tag");
  await told("status", /^Saved/);
  await button("Remove Tag").click();
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([{ name: "price" }, { name: "vendor" }]);
});

it("shows the newest filters after Discard", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await button("Move Vendor later").click();
  await shop.save({ name: "tag" });
  await button("Discard").click();
  await waitForNames("Tag");
});

it("keeps a text that the person writes while an answer is on its way", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR, groups: [BLUE] });
  await open(shop);
  await groupsOf("Color").click();
  await button("Remove Sky from Blue").click();
  const releaseSave = await hold("PUT");
  await button("Save").click();
  await valueField(group("Blue")).fill("Red");
  releaseSave();
  await told("status", "not saved");
  expect((await shop.saved()).version).toBe(2);
  expect(await valueField(group("Blue")).inputValue()).toBe("Red");
  await button("Discard").click();

  // A different person changes the same group, and the page reads the filters slowly.
  await button("People and keys").click();
  const changed = { ...BLUE, values: ["Navy", "Teal"] };
  const green = { value: "Green", values: ["Olive"] };
  await shop.save({ name: COLOR, groups: [green, changed] });
  const releaseRead = await hold("GET");
  await button("Filters").click();
  await groupsOf("Color").click();
  await valueField(group("Blue")).fill("Mint");
  releaseRead();
  await group("Green").waitFor();
  await button("Remove Teal from Blue").waitFor();
  expect(await valueField(group("Blue")).inputValue()).toBe("Mint");
  expect(await valueField(group("Green")).inputValue()).toBe("");
  await told("status", "not saved");
});

it("does not show an old answer after a save", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" });
  await open(shop);
  await waitForNames("Vendor");
  // The page reads the filters again, and this answer comes late.
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/filters", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  });
  await button("People and keys").click();
  await button("Filters").click();
  await waitForNames("Vendor");
  await another().selectOption("Price");
  await button("Add").click();
  await button("Save").click();
  await told("status", /^Saved/);
  release();
  await sleep(300);
  await waitForNames("Vendor", "Price");
});

it.each(["en-12", "aa-a1", "de-de-de", "french"])(
  "refuses the language %s, and does not tell that it is saved",
  async (locale) => {
    const shop = await newShop();
    await shop.save({ name: COLOR, groups: [BLUE] });
    await open(shop);
    await groupsOf("Color").click();
    const blue = group("Blue");
    const language = blue.getByRole("textbox", { name: "Language", exact: true });
    await language.fill(locale);
    await blue.getByRole("textbox", { name: "Name in this language" }).fill("Blau");
    await page.keyboard.press("Enter");
    expect(await blue.getByText("Blau").count()).toBe(0);
    // "Save" opens the part with the problem.
    await groupsOf("Color").click();
    await language.waitFor({ state: "hidden" });
    // Without the name, the server must also not get the other changes.
    await another().selectOption("Price");
    await button("Add").last().click();
    await button("Save").click();
    await language.waitFor();
    expect(await language.evaluate((field) => field === document.activeElement)).toBe(true);
    await told("status", "not saved");
    expect((await shop.saved()).version).toBe(1);
    // The server and the browsers write a code in one form.
    await language.fill(" DE-at ");
    await button("Save").click();
    await told("status", /^Saved/);
    expect((await shop.saved()).filters).toEqual([
      { name: COLOR, groups: [{ ...BLUE, labels: { fr: "Bleu", "de-AT": "Blau" } }] },
      { name: "price" },
    ]);
  },
);

it("moves a filter one time with a double click, and knows when nothing is different", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "type" }, { name: "price" });
  await open(shop);
  await button("Move Type earlier").dblclick();
  await waitForNames("Type", "Vendor", "Price");
  await told("status", "not saved");
  await button("Move Type later").click();
  await waitForNames("Vendor", "Type", "Price");
  await told("status", /^Saved/);
  expect(await button("Save").getAttribute("aria-disabled")).toBe("true");
});

it("forgets that the server gave no answer when the next answer comes", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" });
  await page.route("**/v1/filters", (route) => route.abort());
  await open(shop);
  await told("alert", "The server does not answer");
  await button("People and keys").click();
  await page.unroute("**/v1/filters");
  await button("Filters").click();
  await waitForNames("Vendor");
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("keeps the spaces of a value that it proposes, and only those", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR });
  await page.route("**/v1/preview/search?**", (route) =>
    route.fulfill({
      json: {
        products: [],
        filters: [{ filter: "filter.option.Color", values: [{ value: " Pad " }] }],
      },
    }),
  );
  await open(shop);
  await groupsOf("Color").click();
  await button("Add a group to Color").click();
  await nameField().fill(" Blue ");
  await vi.waitFor(async () => expect(await proposed(group("Blue"))).toEqual([" Pad "]), WAIT);
  for (const value of [" Pad ", " Navy "]) {
    await valueField(group("Blue")).fill(value);
    await page.keyboard.press("Enter");
  }
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([
    { name: COLOR, groups: [{ value: "Blue", values: [" Pad ", "Navy"] }] },
  ]);
});

it("tells the limits in clear words", async () => {
  const shop = await newShop();
  const groups = Array.from({ length: 50 }, (_, place) => ({
    value: `Group ${place}`,
    values: [`Value ${place}`],
  }));
  const names = Array.from({ length: 23 }, (_, place) => ({ name: `option.Part ${place}` }));
  await shop.save({ name: COLOR, groups }, ...names);
  await open(shop);
  await another().selectOption("Price");
  await button("Add").click();
  await another().selectOption("Vendor");
  await button("Add").click();
  await told("alert", "A store can have 25 filters at most.");
  await button("Move Price earlier").click();
  expect(await page.getByRole("alert").count()).toBe(0);
  await groupsOf("Color").click();
  await button("Add a group to Color").click();
  await nameField().fill("One more");
  await valueField(group("One more")).fill("Navy");
  await button("Save").click();
  await told("alert", /^A filter can have 50 groups at most$/);
});

it("puts the focus near an entry that goes away, and a held key removes only one", async () => {
  const shop = await newShop();
  const green = { value: "Green", values: ["Olive", "Mint", "Lime"] };
  await shop.save({ name: "vendor" }, { name: COLOR, groups: [green] }, { name: "price" });
  await open(shop);
  const focused = () =>
    page.evaluate(() => {
      const { activeElement: one } = document;
      return one?.getAttribute("name") ?? one?.id;
    });
  const holdEnter = async () => {
    for (let repeats = 0; repeats < 3; repeats++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
  };
  await groupsOf("Color").click();
  await button("Remove Olive from Green").focus();
  await holdEnter();
  await button("Remove Olive from Green").waitFor({ state: "detached" });
  expect(await group("Green").getByRole("listitem").count()).toBe(2);
  expect(await focused()).toBe("value");
  await button("Remove Vendor").focus();
  await holdEnter();
  await waitForNames("Color", "Price");
  expect(await focused()).toBe("filters");
});

it("shows the saved filters when the search engine does not answer", async () => {
  const shop = await newShop();
  await shop.save({ name: "option.Material" });
  await open(shop);
  await waitForNames("Material");
  await rows().getByText("No product has this now.").waitFor();
  await page.route("**/v1/filters/available", (route) =>
    route.fulfill({ status: 503, json: { error: "The service is not available now." } }),
  );
  await page.reload();
  await told("alert", "not available now");
  await waitForNames("Material");
  expect(await page.getByText("No product has this now.").count()).toBe(0);
  // The server does not tell all names, so the page cannot know if a product has this.
  await page.unroute("**/v1/filters/available");
  await page.route("**/v1/filters/available", (route) =>
    route.fulfill({ json: { filters: [{ name: "vendor" }], partial: true } }),
  );
  await page.reload();
  await page.getByText("more options than this page can show").waitFor();
  expect(await page.getByText("No product has this now.").count()).toBe(0);
  await button("Remove Material").click();
  await button("Save").click();
  await told("status", /^Saved/);
  expect((await shop.saved()).filters).toEqual([]);
});

it("lets a viewer see all and change nothing", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: COLOR, groups: [BLUE] });
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const answer = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; isYou: boolean }[] };
  const viewer = people.find(({ isYou }) => !isYou);
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  const changed = await server.asMerchant(shop.domain, `/v1/people/${viewer?.id}`, init);
  expect(changed.status).toBe(200);
  await open(shop, VIEWER);
  await waitForNames("Vendor", "Color");
  await groupsOf("Color").click();
  for (const text of ["Navy", "Sky", "fr: Bleu"])
    await page.getByText(text, { exact: true }).waitFor();
  const region = page.getByRole("region", { name: "Filters" });
  for (const role of ["button", "textbox", "combobox"] as const) {
    expect(await region.getByRole(role).count(), role).toBe(0);
  }
});

it("operates on a phone", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: COLOR, groups: [BLUE] });
  await page.setViewportSize({ width: 320, height: 640 });
  await open(shop);
  await groupsOf("Color").click();
  await button("Add a group to Color").click();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(320);
});

it("removes the group that the person selected when a new order of the groups comes late", async () => {
  const shop = await newShop();
  const red = { value: "Red", values: ["Red"] };
  await shop.save({ name: COLOR, groups: [BLUE, red] });
  const makeBusy = await prepareBusy(page);
  await open(shop);
  await button("Merchandising").click();
  // A different person changes the order, and the page reads the filters again.
  await shop.save({ name: COLOR, groups: [red, BLUE] });
  const release = await hold("GET");
  await button("Filters").click();
  await groupsOf("Color").click();
  await button("Remove the group Blue").waitFor();
  await makeBusy();
  const answered = page.waitForResponse("**/v1/filters");
  release();
  await (await answered).finished();
  await sleep(200);
  await button("Remove the group Blue").evaluate((remove: HTMLElement) => remove.click());
  await button("Save").click();
  await vi.waitFor(async () => expect((await shop.saved()).version).toBe(3), WAIT);
  expect((await shop.saved()).filters).toEqual([{ name: COLOR, groups: [red] }]);
});
