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
import { gid } from "./shopify-store.ts";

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
const form = (name: string) => page.getByRole("form", { name, exact: true });
type Part = ReturnType<typeof form>;
const nameField = (part: Part) => part.getByRole("textbox", { name: "Name", exact: true });
const valueField = (part: Part) => part.getByRole("combobox", { name: "Value" });
const NEW_GROUP = "Add a group to Color";
/** The values that the browser proposes. */
const proposed = (part: Part) =>
  valueField(part).evaluate((field) =>
    [...((field as HTMLInputElement).list?.options ?? [])].map(({ value }) => value).sort(),
  );
/** What the page shows of the answer that shoppers get after the publication. */
const waitForPreview = (filter: string, ...expected: string[]) =>
  vi.waitFor(async () => {
    const values = page.getByRole("list", { name: `Preview of ${filter}`, exact: true });
    expect((await values.getByRole("listitem").allTextContents()).toSorted()).toEqual(expected);
  }, IN_TIME);
const add = async (name: string) => {
  await another().selectOption(name);
  await button("Add the filter").click();
};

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
  const draft = async () =>
    (await (await shop.send("GET", "rules/draft")).json()) as {
      version: number;
      published: boolean;
      rules: object[];
      synonyms?: object[];
      filters?: object[];
    };
  /** Saves as a different person, who changes only the filters. */
  const save = async (...filters: object[]) => {
    const { version: _, published: __, ...others } = await draft();
    expect((await shop.send("PUT", "rules/draft", { ...others, filters })).status).toBe(200);
  };
  const waitForFilters = (...filters: object[]) =>
    vi.waitFor(async () => expect((await draft()).filters).toEqual(filters), WAIT);
  /** The filters that a shopper gets, with their values. */
  const forShopper = async () =>
    ((await shop.get("search", { count: "store" })).filters ?? []).map(
      ({ filter, values = [] }) => [
        filter.replace("filter.", ""),
        ...values.map(({ value }) => value).sort(),
      ],
    );
  return { ...shop, draft, save, waitForFilters, forShopper };
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await button("Filters").click();
  await page.getByRole("region", { name: "Filters" }).waitFor();
}
/** Holds the requests of the page for the draft until the test releases them. */
async function hold(method: "GET" | "PUT") {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/rules/draft", async (route) => {
    if (route.request().method() === method) await released;
    await route.continue();
  });
  return release;
}

it("selects filters and their order with the keyboard only, and shoppers get them", async () => {
  const shop = await newShop();
  await open(shop);
  await page.getByText("Your store has no filters.").waitFor();
  const addWithKeys = async (label: string) => {
    await another().focus();
    // The browser selects the entry that starts with these letters.
    await page.keyboard.type(label);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: label, exact: true }).waitFor();
  };
  for (const label of ["Vendor", "Price", "Color"]) await addWithKeys(label);
  await waitForNames("Vendor", "Price", "Color");
  // A filter can be there only one time.
  expect(await another().locator("option").allTextContents()).not.toContain("Vendor");

  await button("Move Color earlier").focus();
  await page.keyboard.press("Enter");
  await waitForNames("Vendor", "Color", "Price");
  // The button keeps the focus, so the person can use it again.
  await page.keyboard.press("Enter");
  await waitForNames("Color", "Vendor", "Price");
  await button("Move Color later").focus();
  await page.keyboard.press("Enter");
  await waitForNames("Vendor", "Color", "Price");
  await page.keyboard.press("Enter");
  await waitForNames("Vendor", "Price", "Color");

  await told("status", "changes that shoppers do not see");
  expect(await shop.forShopper()).toEqual([]);
  await button("Publish").focus();
  await page.keyboard.press("Enter");
  await told("status", /^Published/);
  await vi.waitFor(async () => {
    const filters = (await shop.forShopper()).map(([name]) => name);
    expect(filters).toEqual(["vendor", "price", COLOR]);
  }, IN_TIME);
});

it("shows what shoppers get after the publication", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR }, { name: "price" });
  await open(shop);
  await waitForPreview("Color", "Navy (1)", "Red (1)", "Sky (1)");
  await page.getByText("From £10.00 to £10.00", { exact: true }).waitFor();
  await groupsOf("Color").click();
  // One word alone on the last line is not easy to read.
  const words = await page.getByText("Shoppers see a group as one value").evaluate((help) => {
    const text = help.firstChild as Text;
    const range = document.createRange();
    const tops = [...text.data.matchAll(/\S+/g)].map(({ index, 0: word }) => {
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      return range.getBoundingClientRect().top;
    });
    return tops.filter((top) => top === tops.at(-1)).length;
  });
  expect(words).toBeGreaterThan(1);
  await nameField(form(NEW_GROUP)).fill("Blue");
  await valueField(form(NEW_GROUP)).fill("Navy");
  await page.keyboard.press("Enter");
  await valueField(group("Blue")).fill("Sky");
  await page.keyboard.press("Enter");
  await waitForPreview("Color", "Blue (2)", "Red (1)");
  expect(await shop.forShopper()).toEqual([]);
  // This change comes from a different page of the same draft.
  await shop.save({ name: "vendor" });
  await button("Merchandising").click();
  await button("Filters").click();
  await waitForPreview("Vendor", "Marlow (2)", "Northfell (1)");
});

it("shows the prices of the preview in their own currency", async () => {
  const shop = await newShop();
  await shop.save({ name: "price" });
  // An import saves a new currency of the market before the new prices.
  await page.route("**/v1/store", async (route) => {
    const response = await route.fetch();
    const store = (await response.json()) as { markets: object[] };
    const markets = store.markets.map((market) => ({ ...market, currency: "EUR" }));
    await route.fulfill({ response, json: { ...store, markets } });
  });
  await open(shop);
  await page.getByText("From £10.00 to £10.00", { exact: true }).waitFor();
  // The one product of the preview can be without a price.
  await page.route("**/v1/preview/**", async (route) => {
    const response = await route.fetch();
    const preview = (await response.json()) as { products: object[] };
    const products = preview.products.map((one) => ({ ...one, price: undefined }));
    await route.fulfill({ response, json: { ...preview, products } });
  });
  await button("Merchandising").click();
  await button("Filters").click();
  await page.getByText("From €10.00 to €10.00", { exact: true }).waitFor();
});

it("shows no old values when the preview of a change fails", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR });
  await open(shop);
  await waitForPreview("Color", "Navy (1)", "Red (1)", "Sky (1)");
  await groupsOf("Color").click();
  await vi.waitFor(async () => expect(await proposed(form(NEW_GROUP))).toHaveLength(3), WAIT);
  await page.route("**/v1/preview/**", (route) =>
    route.fulfill({ status: 503, json: { error: "The service is not available now." } }),
  );
  await nameField(form(NEW_GROUP)).fill("Blue");
  await valueField(form(NEW_GROUP)).fill("Navy");
  await page.keyboard.press("Enter");
  await told("alert", "not available now");
  await waitForPreview("Color");
  // The next change with an answer brings the values back.
  await page.unroute("**/v1/preview/**");
  await valueField(group("Blue")).fill("Sky");
  await page.keyboard.press("Enter");
  await waitForPreview("Color", "Blue (2)", "Red (1)");
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("puts values into a group, and proposes only the values without a group", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR });
  await open(shop);
  await groupsOf("Color").click();
  const next = form(NEW_GROUP);
  await vi.waitFor(async () => expect(await proposed(next)).toEqual(["Navy", "Red", "Sky"]), WAIT);
  await nameField(next).fill("Blue");
  await valueField(next).fill("Navy");
  await page.keyboard.press("Enter");
  const blue = group("Blue");
  await valueField(blue).fill("Sky");
  await page.keyboard.press("Enter");
  await button("Remove Sky from Blue").waitFor();
  // The field is ready for the next value.
  await page.keyboard.type("Teal");
  await page.keyboard.press("Enter");
  await button("Remove Teal from Blue").waitFor();
  expect(await proposed(next)).toEqual(["Red"]);
  // A product with the name of the group as its value is already in the group.
  await nameField(next).fill("Red");
  await valueField(next).fill("Crimson");
  await page.keyboard.press("Enter");
  await group("Red").waitFor();
  expect(await proposed(next)).toEqual([]);
  await button("Remove the group Red").click();
  await shop.waitForFilters({
    name: COLOR,
    groups: [{ value: "Blue", values: ["Navy", "Sky", "Teal"] }],
  });
  await button("Publish").click();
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
  await button("Rename Blue").click();
  const blue = group("Dark blue");
  await blue.getByRole("textbox", { name: "Language", exact: true }).fill("de");
  await blue.getByRole("textbox", { name: "Name in this language" }).fill("Dunkelblau");
  await page.keyboard.press("Enter");
  await button("Remove de: Dunkelblau from Dark blue").waitFor();
  await button("Remove the group Red").click();
  await button("Remove Vendor").click();
  await waitForNames("Color");
  const labels = { fr: "Bleu", de: "Dunkelblau" };
  await shop.waitForFilters({
    name: COLOR,
    groups: [{ value: "Dark blue", labels, values: ["Navy"] }],
  });
  // The server refuses a group without a value.
  await button("Remove Navy from Dark blue").click();
  await told("alert", "A group must have one value or more.");
  await button("Remove Navy from Dark blue").waitFor();
  await button("Remove fr: Bleu from Dark blue").click();
  await button("Remove de: Dunkelblau from Dark blue").click();
  await shop.waitForFilters({ name: COLOR, groups: [{ value: "Dark blue", values: ["Navy"] }] });
  await button("Remove the group Dark blue").click();
  await shop.waitForFilters({ name: COLOR });
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("does not lose the changes of the other pages, and they do not lose the filters", async () => {
  const shop = await newShop();
  const rules = [{ name: "Sale", queries: ["shirt"], pin: [gid("Product", 1)] }];
  const others = { rules, synonyms: [{ words: ["tee", "shirt"] }] };
  await shop.send("PUT", "rules/draft", { ...others, filters: [{ name: "vendor" }] });
  await open(shop);
  await waitForNames("Vendor");
  await add("Price");
  await waitForNames("Vendor", "Price");
  // The next page waits for this save, and does not call it a different person.
  const release = await hold("PUT");
  await button("Move Price earlier").click();
  await button("Synonyms and redirects").click();
  release();
  await button("Remove: tee = shirt").click();
  await vi.waitFor(async () => expect((await shop.draft()).synonyms).toEqual([]), WAIT);
  const filters = [{ name: "price" }, { name: "vendor" }];
  expect(await shop.draft()).toMatchObject({ rules, filters });

  await button("Merchandising").click();
  await page.getByRole("searchbox", { name: "Search text" }).fill("hat");
  await page.keyboard.press("Enter");
  await page.getByRole("combobox", { name: "Rule for Hat" }).selectOption("Pin");
  await vi.waitFor(async () => expect((await shop.draft()).rules).toHaveLength(2), WAIT);
  expect(await shop.draft()).toMatchObject({ filters });
  // One button gives all of it to the shoppers.
  await button("Publish").click();
  await told("status", /^Published/);
  await button("Filters").click();
  await told("status", /^Published/);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("saves and publishes nothing over the change of a different person", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR, groups: [BLUE] });
  await open(shop);
  await groupsOf("Color").click();
  await shop.save({ name: "vendor" }, { name: COLOR, groups: [BLUE] });
  await valueField(group("Blue")).fill("Teal");
  await page.keyboard.press("Enter");
  await told("alert", "different person");
  await waitForNames("Vendor", "Color");
  // The text is still in the field, so the person can do it again.
  expect(await valueField(group("Blue")).inputValue()).toBe("Teal");
  await page.keyboard.press("Enter");
  const changed = { ...BLUE, values: ["Navy", "Sky", "Teal"] };
  await shop.waitForFilters({ name: "vendor" }, { name: COLOR, groups: [changed] });
  expect(await page.getByRole("alert").count()).toBe(0);

  await shop.save({ name: "tag" });
  await button("Publish").click();
  await told("alert", "different person");
  await waitForNames("Tag");
  expect((await shop.draft()).published).toBe(false);
});

it("tells about a lost change until the person makes a change, also after a publication", async () => {
  const shop = await newShop();
  await shop.save({ name: "tag" });
  await open(shop);
  await waitForNames("Tag");
  await shop.save({ name: "vendor" });
  await add("Price");
  const lost = "your last changes are not saved";
  await told("alert", lost);
  await waitForNames("Vendor");
  await button("Publish").click();
  await told("status", "Published");
  await told("alert", lost);
  await add("Price");
  await waitForNames("Vendor", "Price");
  expect(await page.getByRole("alert").count()).toBe(0);

  // An alert about a publication goes away with the next one.
  await shop.save({ name: "tag" });
  await button("Publish").click();
  await told("alert", "nothing is published");
  await button("Publish").click();
  await told("status", "Published");
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("tells on a different view that a change of the filters failed", async () => {
  const shop = await newShop();
  await open(shop);
  const release = await hold("PUT");
  await add("Price");
  await shop.save({ name: "vendor" });
  await button("People and keys").click();
  release();
  await told("alert", /“Filters”.*different person/);
  await button("Filters").click();
  await waitForNames("Vendor");
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("shows the draft of the server again after a save that failed", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "price" });
  await open(shop);
  await waitForNames("Vendor", "Price");
  await page.route("**/v1/rules/draft", (route) =>
    route.request().method() === "PUT" ? route.abort() : route.continue(),
  );
  await button("Move Vendor later").click();
  await told("alert", "The server does not answer");
  await waitForNames("Vendor", "Price");
  await page.unroute("**/v1/rules/draft");
  await page.route("**/v1/rules/draft", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 413, json: { error: "The request is too large" } })
      : route.continue(),
  );
  await button("Move Vendor later").click();
  await told("alert", /too large/);
  await page.unroute("**/v1/rules/draft");
  await button("Move Vendor later").click();
  await waitForNames("Price", "Vendor");
  expect(await page.getByRole("alert").count()).toBe(0);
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
  await button("Remove Olive from Green").waitFor({ state: "detached" });
  await button("Remove the group Blue").dblclick();
  await group("Blue").waitFor({ state: "detached" });
  // Time for a change that must not occur.
  await sleep(300);
  const left = { value: "Green", values: ["Mint", "Lime"] };
  await shop.waitForFilters({ name: COLOR, groups: [left] }, { name: "price" });
});

it("keeps a text in its own group when the person removes the group before it", async () => {
  const shop = await newShop();
  const red = { value: "Red", labels: { fr: "Rouge" }, values: ["Red"] };
  await shop.save({ name: COLOR, groups: [BLUE, red] });
  await open(shop);
  await groupsOf("Color").click();
  await valueField(group("Red")).fill("Ruby");
  await button("Remove the group Blue").click();
  await group("Blue").waitFor({ state: "detached" });
  expect(await valueField(group("Red")).inputValue()).toBe("Ruby");
  await valueField(group("Red")).press("Enter");
  await shop.waitForFilters({ name: COLOR, groups: [{ ...red, values: ["Red", "Ruby"] }] });
});

it("keeps the next text when the person writes it during a save", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR, groups: [BLUE] });
  await open(shop);
  await groupsOf("Color").click();
  const release = await hold("PUT");
  const field = valueField(group("Blue"));
  await field.fill("Teal");
  await field.press("Enter");
  await field.fill("Mint");
  release();
  await button("Remove Teal from Blue").waitFor();
  expect(await field.inputValue()).toBe("Mint");
  await field.press("Enter");
  await shop.waitForFilters({
    name: COLOR,
    groups: [{ ...BLUE, values: ["Navy", "Sky", "Teal", "Mint"] }],
  });
});

it("tells that a group is gone when the person changes it after its end", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR, groups: [BLUE] });
  await open(shop);
  await groupsOf("Color").click();
  const release = await hold("PUT");
  await button("Remove the group Blue").click();
  await valueField(group("Blue")).fill("Teal");
  await page.keyboard.press("Enter");
  release();
  await told("alert", "The group “Blue” is not there now, so nothing changed.");
  await shop.waitForFilters({ name: COLOR });
});

it.each(["en-12", "aa-a1", "de-de-de", "french"])(
  "refuses the language %s, and keeps the text",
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
    expect(await language.evaluate((field) => field === document.activeElement)).toBe(true);
    expect((await shop.draft()).version).toBe(1);
    // The server and the browsers write a code in one form.
    await language.fill(" DE-at ");
    await page.keyboard.press("Enter");
    await button("Remove de-AT: Blau from Blue").waitFor();
    await shop.waitForFilters({
      name: COLOR,
      groups: [{ ...BLUE, labels: { fr: "Bleu", "de-AT": "Blau" } }],
    });
  },
);

it("moves a filter one time with a double click", async () => {
  const shop = await newShop();
  await shop.save({ name: "vendor" }, { name: "type" }, { name: "price" });
  await open(shop);
  await button("Move Price earlier").dblclick();
  await waitForNames("Vendor", "Price", "Type");
  await sleep(300);
  await waitForNames("Vendor", "Price", "Type");
});

it("keeps the spaces of a value that it proposes, and only those", async () => {
  const shop = await newShop();
  await shop.save({ name: COLOR });
  await page.route("**/v1/preview/search?**", (route) =>
    route.fulfill({
      json: {
        products: [],
        filters: [{ filter: "filter.option.Color", values: [{ value: " Pad ", label: " Pad " }] }],
        draft: { version: 0, rules: [], otherTimes: [] },
      },
    }),
  );
  await open(shop);
  await groupsOf("Color").click();
  const next = form(NEW_GROUP);
  await vi.waitFor(async () => expect(await proposed(next)).toEqual([" Pad "]), WAIT);
  await nameField(next).fill(" Blue ");
  await valueField(next).fill(" Pad ");
  await page.keyboard.press("Enter");
  await valueField(group("Blue")).fill(" Navy ");
  await page.keyboard.press("Enter");
  await shop.waitForFilters({
    name: COLOR,
    groups: [{ value: "Blue", values: [" Pad ", "Navy"] }],
  });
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
  await add("Price");
  await button("Remove Price").waitFor();
  await add("Vendor");
  await told("alert", "A store can have 25 filters at most.");
  await button("Move Price earlier").click();
  await vi.waitFor(async () => expect(await page.getByRole("alert").count()).toBe(0), WAIT);
  await groupsOf("Color").click();
  await nameField(form(NEW_GROUP)).fill("One more");
  await valueField(form(NEW_GROUP)).fill("Navy");
  await page.keyboard.press("Enter");
  await told("alert", /^A filter can have 50 groups at most$/);
  expect(await nameField(form(NEW_GROUP)).inputValue()).toBe("One more");
  // Two groups with one name would be the same group for a shopper.
  await nameField(form(NEW_GROUP)).fill("Group 3");
  await page.keyboard.press("Enter");
  await told("alert", "“Color” already has the group “Group 3”.");
});

it("puts the focus near an entry that goes away, and a held key removes only one", async () => {
  const shop = await newShop();
  const labels = { fr: "Vert", de: "Grün" };
  const green = { value: "Green", labels, values: ["Olive", "Mint", "Lime"] };
  await shop.save({ name: "vendor" }, { name: COLOR, groups: [green] }, { name: "price" });
  await open(shop);
  const waitForFocus = (expected: string) =>
    vi.waitFor(
      async () =>
        expect(
          await page.evaluate(() => {
            const { activeElement: one } = document;
            return one?.getAttribute("name") ?? one?.textContent;
          }),
        ).toBe(expected),
      WAIT,
    );
  const holdEnter = async () => {
    for (let repeats = 0; repeats < 3; repeats++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
  };
  await groupsOf("Color").click();
  await button("Remove Olive from Green").focus();
  await holdEnter();
  await button("Remove Olive from Green").waitFor({ state: "detached" });
  await waitForFocus("value");
  expect(await group("Green").getByRole("listitem").count()).toBe(4);
  await button("Remove fr: Vert from Green").focus();
  await holdEnter();
  await button("Remove fr: Vert from Green").waitFor({ state: "detached" });
  await waitForFocus("locale");
  expect(await group("Green").getByRole("listitem").count()).toBe(3);
  await button("Remove the group Green").focus();
  await holdEnter();
  await waitForFocus("Groups of Color");
  await button("Remove Vendor").focus();
  await holdEnter();
  await waitForNames("Color", "Price");
  await waitForFocus("Filters");
  // The person leaves the button during the save. Nothing takes the focus while the form is there.
  const release = await hold("PUT");
  await button("Add the filter").click();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  release();
  await vi.waitFor(async () => expect(await names()).toHaveLength(3), WAIT);
  await told("status", "changes that shoppers do not see");
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  // The form goes away with the last filter that a person can add.
  await button("Add the filter").focus();
  while (await another().isVisible()) {
    const before = (await names()).length;
    await page.keyboard.press("Enter");
    await vi.waitFor(async () => expect(await names()).toHaveLength(before + 1), WAIT);
  }
  await waitForFocus("Filters");
});

it("shows the filters when the search engine does not answer", async () => {
  const shop = await newShop();
  await shop.save({ name: "option.Material" });
  await open(shop);
  await waitForNames("Material");
  await rows().getByText("No product has this now.").waitFor();
  const unavailable = { status: 503, json: { error: "The service is not available now." } };
  await page.route("**/v1/filters/available", (route) => route.fulfill(unavailable));
  await page.route("**/v1/preview/**", (route) => route.fulfill(unavailable));
  await page.reload();
  await told("alert", "not available now");
  await waitForNames("Material");
  // One cause gives one alert.
  await sleep(500);
  expect(await page.getByRole("alert").count()).toBe(1);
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
  await shop.waitForFilters();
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
  await waitForPreview("Color", "Blue (2)", "Red (1)");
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
  await nameField(form(NEW_GROUP)).fill("Red");
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(320);
});

it("removes the group that the person selected when a new order of the groups comes late", async () => {
  const shop = await newShop();
  const red = { value: "Red", values: ["Red"] };
  await shop.save({ name: COLOR, groups: [BLUE, red] });
  const makeBusy = await prepareBusy(page);
  await open(shop);
  await groupsOf("Color").click();
  await button("Remove the group Blue").waitFor();
  // A different person changes the order. The page learns it when its next save fails.
  await shop.save({ name: COLOR, groups: [red, BLUE] });
  await makeBusy();
  const answered = page.waitForResponse(
    (answer) => answer.url().endsWith("/rules/draft") && answer.request().method() === "GET",
  );
  await add("Price");
  await (await answered).finished();
  await sleep(200);
  await button("Remove the group Blue").evaluate((remove: HTMLElement) => remove.click());
  await shop.waitForFilters({ name: COLOR, groups: [red] });
});
