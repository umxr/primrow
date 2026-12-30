// UMA-308: a person makes the rules on a page, by mouse and by keyboard, in a real browser.
import { setTimeout } from "node:timers/promises";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPages, clickAsSafari, prepareBusy, startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct, type TestStore } from "./shopify-store.ts";

const WAIT = { timeout: 5000 };
const [OWNER, VIEWER] = ["1", "2"];
const PRODUCTS: TestProduct[] = [
  { id: 1, title: "Linen shirt", tags: ["new"], vendor: "Acme" },
  { id: 2, title: "Cotton shirt", tags: ["old"], vendor: "Acme" },
  { id: 3, title: "Wool hat", tags: ["new"], vendor: "Bolt" },
  { id: 4, title: "Leather belt", vendor: "Bolt" },
  { id: 5, title: "Rain coat", vendor: "Bolt" },
  { id: 6, title: "Draft scarf", status: "DRAFT" as const },
].map((product) => ({
  ...product,
  variants: [{ value: "One", price: product.id * 10, isSoldOut: product.id === 5 }],
}));
const [SUMMER, WINTER] = [gid("Collection", 1), gid("Collection", 2)];
const product = (id: number) => gid("Product", id);
/** The order of the merchant in the collection "Summer". */
const USUAL = ["Linen shirt", "Cotton shirt", "Wool hat", "Leather belt", "Rain coat"];
const [LINEN, COTTON, HAT, BELT, COAT] = USUAL as [string, string, string, string, string];

const idOf = (title: string) => product(USUAL.indexOf(title) + 1);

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
const cards = () => page.getByRole("list", { name: "Products" }).getByRole("listitem");
const card = (title: string) => cards().filter({ hasText: title });
const ruleOf = (title: string) => page.getByRole("combobox", { name: `Rule for ${title}` });
const titles = () => cards().getByRole("heading").allTextContents();
const waitForOrder = (...expected: string[]) =>
  vi.waitFor(async () => expect(await titles()).toEqual(expected), WAIT);

/** A store with its products in the index. */
async function newShop(other: Partial<TestStore> = {}) {
  const store: TestStore = {
    locales: [{ locale: "en", published: true }],
    markets: [
      { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
      { id: 2, countries: ["US", "CA"], currency: "USD", rate: 2 },
    ],
    backupRegion: "GB",
    definitions: [],
    products: PRODUCTS.map((one) => (one.id === 4 ? { ...one, notIn: [2] } : one)),
    collections: [
      { id: 1, title: "Summer", productIds: [1, 2, 3, 4, 5, 6] },
      { id: 2, title: "Winter", productIds: [3, 5] },
    ],
    ...other,
  };
  const shop = await installShop(server, shopify, `screens-${++shops}.myshopify.com`, store);
  // The places in the collections come into the index after the products.
  const path = `collections/${encodeURIComponent(SUMMER)}/products`;
  const total = async () => (await shop.get(path)).total;
  const inFirst = store.collections[0]?.productIds ?? [];
  const drafts = store.products.filter(({ status }) => status === "DRAFT").length;
  await vi.waitFor(async () => expect(await total()).toBe(inFirst.length - drafts), {
    timeout: 15_000,
    interval: 100,
  });
  const draft = async () =>
    (await (await shop.send("GET", "rules/draft")).json()) as {
      version: number;
      published: boolean;
      rules: object[];
    };
  /** The rules of the version that the shoppers get. */
  const published = async () => {
    const list = await (await shop.send("GET", "rules/versions")).json();
    const [last] = (list as { versions: { version: number }[] }).versions;
    if (!last) return undefined;
    const answer = await shop.send("GET", `rules/versions/${last.version}`);
    return ((await answer.json()) as { rules: object[] }).rules;
  };
  const save = async (rules: object[]) =>
    expect((await shop.send("PUT", "rules/draft", { rules })).status).toBe(200);
  /** What a shopper gets. */
  const inSummer = async () =>
    (await shop.get(`collections/${encodeURIComponent(SUMMER)}/products`)).products.map(
      ({ id }) => PRODUCTS.find((one) => product(one.id) === id)?.title,
    );
  return { ...shop, draft, published, save, inSummer };
}

async function open({ domain }: Shop, user = OWNER) {
  await page.exposeFunction("newIdToken", () => server.idToken(domain, user));
  await page.route("https://cdn.shopify.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "window.shopify = { idToken: () => window.newIdToken() };",
    }),
  );
  await page.goto(`${server.url}/?id_token=${server.idToken(domain, user)}`);
}
/** Holds the requests of the page until the test releases them. */
async function hold(address: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(address, async (route) => {
    await released;
    await route.continue();
  });
  return release;
}
/** Waits until the page has the next list from the server. React can show it later. */
async function waitForList() {
  const answers = await Promise.all([
    page.waitForResponse("**/v1/preview/**"),
    page.waitForResponse(
      (answer) => answer.url().endsWith("/rules/draft") && answer.request().method() === "GET",
    ),
  ]);
  await Promise.all(answers.map((answer) => answer.finished()));
  await setTimeout(200);
}
async function openSummer(shop: Shop, user?: string) {
  await open(shop, user);
  await button(/^Summer/).click();
  await cards().first().waitFor();
}

describe("a collection", () => {
  it("shows its products as a shopper gets them, and an action puts a product first", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await waitForOrder(...USUAL);
    await card(LINEN).getByText("£10.00").waitFor();

    await ruleOf(HAT).selectOption("Pin");
    await waitForOrder(HAT, LINEN, COTTON, BELT, COAT);
    await card(HAT).getByText("Pinned", { exact: true }).waitFor();
    await ruleOf(BELT).selectOption("Pin");
    await waitForOrder(HAT, BELT, LINEN, COTTON, COAT);
    expect((await shop.draft()).rules).toEqual([
      { collections: [SUMMER], pin: [product(3), product(4)] },
    ]);
    expect(await shop.inSummer(), "before the person publishes").toEqual(USUAL);

    await page.getByText("Your store has changes that shoppers do not see").waitFor();
    await button("Publish").click();
    await told("status", "Published");
    expect(await button("Publish").isDisabled()).toBe(true);
    await vi.waitFor(
      async () => expect(await shop.inSummer()).toEqual([HAT, BELT, LINEN, COTTON, COAT]),
      { timeout: 15_000, interval: 200 },
    );
  });

  it("gets a new order with the mouse", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await waitForOrder(...USUAL);
    await card(COAT).dragTo(card(LINEN));
    await waitForOrder(COAT, LINEN, COTTON, HAT, BELT);
    await card(HAT).dragTo(card(COAT), { targetPosition: { x: 10, y: 40 } });
    await waitForOrder(HAT, COAT, LINEN, COTTON, BELT);
    // From the first place to the place after the second product.
    const box = await card(COAT).boundingBox();
    await card(HAT).dragTo(card(COAT), {
      targetPosition: { x: (box?.width ?? 0) - 10, y: 40 },
    });
    await waitForOrder(COAT, HAT, LINEN, COTTON, BELT);
    // Only the pinned products have a fixed place.
    await card(COAT).dragTo(card(BELT));
    await waitForOrder(HAT, LINEN, COTTON, BELT, COAT);
    expect((await shop.draft()).rules).toEqual([{ collections: [SUMMER], pin: [product(3)] }]);
  });

  it("tells why a collection has more products than its list", async () => {
    const shop = await newShop();
    await open(shop);
    // The draft is in the collection, but not in the list of the shoppers.
    await button(/^Summer 6$/).click();
    await page.getByText("5 products. Drag").waitFor(WAIT);
    await page
      .getByText(
        "These numbers also have products that shoppers cannot see, such as drafts and hidden products.",
      )
      .waitFor({ timeout: 1000 });
    // The text is long, but the two fields stay in one row.
    const rowOf = async (label: string) => (await page.getByLabel(label).boundingBox())?.y;
    expect(await rowOf("Search text")).toBe(await rowOf("Find a collection"));
    // The text tells about the numbers, so it goes away with them.
    await page.getByLabel("Find a collection").fill("no such title");
    await page.getByText("No collection has this title.").waitFor(WAIT);
    expect(await page.getByText("These numbers also have").count()).toBe(0);
  });

  it("gets all actions with the keyboard only", async () => {
    const shop = await newShop();
    await open(shop);
    await button(/^Winter/).waitFor();
    await page.getByLabel("Find a collection").focus();
    await page.keyboard.type("summ");
    await vi.waitUntil(async () => (await button(/^Winter/).count()) === 0, WAIT);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await waitForOrder(...USUAL);

    /** Selects by the first letter, as in each list of a browser. */
    const select = async (title: string, letters: string) => {
      await ruleOf(title).focus();
      await page.keyboard.type(letters);
      await vi.waitUntil(() => ruleOf(title).isEnabled(), WAIT);
    };
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    await select(BELT, "Pi");
    await waitForOrder(BELT, LINEN, COTTON, HAT, COAT);
    expect(await focused(), "the focus stays on the product").toBe(`Rule for ${BELT}`);
    await select(COAT, "Pi");
    await waitForOrder(BELT, COAT, LINEN, COTTON, HAT);
    await button(`Move ${COAT} earlier`).focus();
    await page.keyboard.press("Enter");
    await waitForOrder(COAT, BELT, LINEN, COTTON, HAT);
    // The first product cannot go earlier, so its other button gets the focus.
    await vi.waitFor(async () => expect(await focused()).toBe(`Move ${COAT} later`), WAIT);
    await select(HAT, "Bo");
    await waitForOrder(COAT, BELT, HAT, LINEN, COTTON);
    await select(LINEN, "Bu");
    await waitForOrder(COAT, BELT, HAT, COTTON, LINEN);
    await button("Publish").focus();
    await page.keyboard.press("Enter");
    await told("status", "Published");
    expect((await shop.draft()).published).toBe(true);
  });

  it("hides a product, and shows it again", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await ruleOf(COTTON).selectOption("Hide");
    await waitForOrder(LINEN, HAT, BELT, COAT);
    const hidden = page.getByRole("list", { name: "Hidden products" });
    await hidden.getByText(COTTON).waitFor();
    await button(`Show ${COTTON}`).click();
    await waitForOrder(...USUAL);
    expect(await hidden.count()).toBe(0);
    // The button went away. Without this, the next Tab key starts at the top of the page.
    const focused = () => page.evaluate(() => document.activeElement?.textContent);
    await vi.waitFor(async () => expect(await focused()).toBe("Summer"), WAIT);
    expect((await shop.draft()).rules, "a rule without an action goes away").toEqual([]);
  });

  it("keeps the place of the keyboard after a click in Safari", async () => {
    await clickAsSafari(page);
    await openSummer(await newShop());
    await ruleOf(COTTON).selectOption("Hide");
    await button(`Show ${COTTON}`).click();
    await waitForOrder(...USUAL);
    const focused = () => page.evaluate(() => document.activeElement?.textContent);
    await vi.waitFor(async () => expect(await focused()).toBe("Summer"), WAIT);
  });

  it("tells the pinned products that no shopper can see now", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], pin: [product(4), product(6), product(1)] }]);
    await openSummer(shop);
    await waitForOrder(BELT, LINEN, COTTON, HAT, COAT);
    const missing = page.getByRole("list", { name: "Pinned, but not in this list" });
    expect(await missing.getByRole("listitem").count()).toBe(1);
    await missing.getByText("Draft scarf").waitFor();
    // The step goes over the product that the person cannot see.
    await button(`Move ${LINEN} earlier`).click();
    await waitForOrder(LINEN, BELT, COTTON, HAT, COAT);

    // The belt is not in this market.
    await page.getByRole("combobox", { name: "Market" }).selectOption({ label: "USD: CA, US" });
    await waitForOrder(LINEN, COTTON, HAT, COAT);
    await missing.getByText(BELT).waitFor();
    await card(LINEN).getByText("$20.00").waitFor();
    // A change here must not lose the products that this market does not have.
    await button(`Move ${LINEN} later`).waitFor();
    await ruleOf(HAT).selectOption("Pin");
    await waitForOrder(LINEN, HAT, COTTON, COAT);
    await button("Remove Draft scarf").click();
    await vi.waitUntil(async () => (await missing.getByText("Draft scarf").count()) === 0, WAIT);
    // The page shows the change before the server has it.
    const rules = [{ collections: [SUMMER], pin: [product(1), product(4), product(3)] }];
    await vi.waitFor(async () => expect((await shop.draft()).rules).toEqual(rules), WAIT);
  });

  it("gets rules for many products", async () => {
    const shop = await newShop();
    await openSummer(shop);
    const form = page.getByRole("form", { name: "Add a rule for many products" });
    const add = async (action: string, by: string, value: string) => {
      await form.getByRole("combobox", { name: "Action" }).selectOption(action);
      await form.getByRole("combobox", { name: "Products with" }).selectOption(by);
      const field = form.getByLabel("Value");
      if (await field.evaluate((one) => one.tagName === "SELECT")) await field.selectOption(value);
      else await field.fill(value);
      await form.getByRole("button", { name: "Add" }).click();
    };
    await add("Boost", "Vendor", "Bolt");
    await waitForOrder(HAT, BELT, COAT, LINEN, COTTON);
    await card(BELT).getByText("Boosted", { exact: true }).waitFor();
    // The product has no rule of its own.
    expect(await ruleOf(BELT).inputValue()).toBe("");
    await add("Bury", "Availability", "Sold out");
    await waitForOrder(HAT, BELT, LINEN, COTTON, COAT);
    await add("Hide", "Tag", "old");
    expect(await form.getByRole("combobox", { name: "Action" }).inputValue()).toBe("hide");
    await waitForOrder(HAT, BELT, LINEN, COAT);
    // A value that no product of the list has now can come later.
    await add("Boost", "Type", "Not yet");
    // The next rule is frequently of the same type, so the form keeps the selection.
    expect(await form.getByRole("combobox", { name: "Products with" }).inputValue()).toBe("type");
    expect(await form.getByLabel("Value").inputValue()).toBe("");
    const rules = page.getByRole("list", { name: "Rules for many products" });
    await rules.getByText("Not yet").waitFor();
    expect(await rules.getByRole("listitem").allTextContents()).toEqual([
      expect.stringMatching(/Boost.*Vendor.*Bolt/),
      expect.stringMatching(/Boost.*Type.*Not yet/),
      expect.stringMatching(/Bury.*Sold out/),
      expect.stringMatching(/Hide.*Tag.*old/),
    ]);
    await rules.getByRole("button", { name: /^Remove.*Bolt/ }).click();
    await waitForOrder(LINEN, HAT, BELT, COAT);
    expect((await shop.draft()).rules).toEqual([
      {
        collections: [SUMMER],
        boost: [{ filter: "type", values: ["Not yet"] }],
        bury: [{ filter: "available", values: ["false"] }],
        hide: [{ filter: "tag", values: ["old"] }],
      },
    ]);
  });

  it("removes one rule for many products with a double click", async () => {
    const shop = await newShop();
    const boost = ["one", "two", "three"].map((value) => ({ filter: "tag", values: [value] }));
    await shop.save([{ collections: [SUMMER], boost }]);
    await openSummer(shop);
    const rules = page.getByRole("list", { name: "Rules for many products" });
    // The mouse does not scroll.
    await page.setViewportSize({ width: 1280, height: 2000 });
    const box = await rules.getByRole("button").first().boundingBox();
    if (!box) throw new Error("The button is not on the page");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    // The next rule takes the place below the mouse between the two clicks.
    await vi.waitFor(async () => expect(await rules.getByRole("listitem").count()).toBe(2), WAIT);
    // "click" would send the first click of the pair again.
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await setTimeout(500);
    expect((await shop.draft()).rules).toEqual([{ collections: [SUMMER], boost: boost.slice(1) }]);
  });

  it("keeps a new rule when the next change comes before the page shows it", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], boost: [{ filter: "vendor", values: ["Bolt"] }] }]);
    const makeBusy = await prepareBusy(page);
    await openSummer(shop);
    await waitForOrder(HAT, BELT, COAT, LINEN, COTTON);
    const form = page.getByRole("form", { name: "Add a rule for many products" });
    await form.getByRole("combobox", { name: "Products with" }).selectOption("type");
    await form.getByLabel("Value").fill("Not yet");
    await makeBusy();
    const answered = waitForList();
    await form.getByRole("button", { name: "Add" }).click();
    await answered;
    await button(/^Remove.*Bolt/).click();
    const rules = [{ collections: [SUMMER], boost: [{ filter: "type", values: ["Not yet"] }] }];
    await vi.waitFor(async () => expect((await shop.draft()).version).toBe(3), WAIT);
    expect((await shop.draft()).rules).toEqual(rules);
  });

  it("changes the list on the page when the next list comes late", async () => {
    const shop = await newShop();
    const boost = [{ filter: "vendor", values: ["Bolt"] }];
    const [summer, winter] = [SUMMER, WINTER].map((id) => ({ collections: [id], boost }));
    await shop.save([summer, winter] as object[]);
    const makeBusy = await prepareBusy(page);
    await openSummer(shop);
    await waitForOrder(HAT, BELT, COAT, LINEN, COTTON);
    await makeBusy();
    const answered = waitForList();
    await button(/^Winter/).click();
    await answered;
    // In one step, because the next list must not come between the look and the click.
    const shown = await button(/^Remove.*Bolt/).evaluate((remove: HTMLElement) => {
      const title = document.querySelector("#list")?.textContent;
      remove.click();
      return title;
    });
    await vi.waitFor(async () => expect((await shop.draft()).version).toBe(2), WAIT);
    expect((await shop.draft()).rules, shown ?? "").toEqual([shown === "Summer" ? winter : summer]);
  });
});

describe("a search", () => {
  it("gets its own rules, and a pinned product does not need the words", async () => {
    const shop = await newShop();
    await open(shop);
    await page.getByLabel("Search text").fill("shirt");
    await page.keyboard.press("Enter");
    await vi.waitFor(
      async () => expect((await titles()).toSorted()).toEqual([COTTON, LINEN]),
      WAIT,
    );
    const [first, second] = (await titles()) as [string, string];
    await page.getByLabel("Pin another product").fill("wool");
    await button(`Pin ${HAT}`).click();
    await waitForOrder(HAT, first, second);
    await ruleOf(second).selectOption("Pin");
    await waitForOrder(HAT, second, first);
    const pin = [HAT, second].map(idOf);
    expect((await shop.draft()).rules).toEqual([{ queries: ["shirt"], pin }]);
  });

  it("changes the rule of a text that is the same for a shopper", async () => {
    const shop = await newShop();
    await shop.save([{ queries: ["Shirt"], pin: [product(2)] }]);
    await open(shop);
    await page.getByLabel("Search text").fill("shirts");
    await page.keyboard.press("Enter");
    await waitForOrder(COTTON, LINEN);
    expect(await ruleOf(COTTON).inputValue()).toBe("pin");
    await ruleOf(COTTON).selectOption("Bury");
    await waitForOrder(LINEN, COTTON);
    expect((await shop.draft()).rules).toEqual([
      { queries: ["Shirt"], bury: [{ products: [product(2)] }] },
    ]);
  });

  it("tells why shoppers do not see all of these products", async () => {
    const shop = await newShop();
    const redirects = [{ queries: ["wool"], url: "/pages/wool" }];
    expect((await shop.send("PUT", "rules/draft", { rules: [], redirects })).status).toBe(200);
    await open(shop);
    await page.getByLabel("Search text").fill("wool");
    await page.keyboard.press("Enter");
    await page.getByText("Shoppers go to /pages/wool for this text").waitFor();
    await page.getByLabel("Search text").fill("linen helicopter");
    await page.keyboard.press("Enter");
    await page.getByText("No product has all words").waitFor();
    expect(await page.getByText("Shoppers go to").count()).toBe(0);
  });

  it("keeps the market, and finds only other products of this market to pin", async () => {
    await open(await newShop());
    await page.getByRole("combobox", { name: "Market" }).selectOption({ label: "USD: CA, US" });
    await page.getByLabel("Search text").fill("wool");
    await page.keyboard.press("Enter");
    await card(HAT).getByText("$60.00").waitFor();
    const found = page.getByRole("list", { name: "Products to pin" }).getByRole("button");
    const another = page.getByLabel("Pin another product");
    await another.fill("shirt");
    await vi.waitFor(async () => expect(await found.count()).toBe(2), WAIT);
    await button(`Pin ${LINEN}`).click();
    await waitForOrder(LINEN, HAT);
    expect(await found.allTextContents()).toEqual([`Pin ${COTTON}`]);
    // The belt is not in this market.
    await another.fill("leather");
    await vi.waitFor(async () => expect(await found.count()).toBe(0), WAIT);
    await button(/^Winter/).click();
    await card(COAT).getByText("$100.00").waitFor();
    expect(await page.getByRole("combobox", { name: "Market" }).inputValue()).toBe(
      gid("Market", 2),
    );
  });

  it("tells that no product is there", async () => {
    await open(await newShop());
    await page.getByLabel("Search text").fill("zzzzzz");
    await page.keyboard.press("Enter");
    await page.getByText("No product is in this list").waitFor();
  });
});

describe("the draft", () => {
  it("keeps the rules that this page does not show", async () => {
    const shop = await newShop();
    const shared = { name: "Both", collections: [SUMMER, gid("Collection", 2)], pin: [product(5)] };
    const other = { queries: ["hat"], boost: [{ products: [product(3)] }] };
    const synonyms = [{ words: ["hat", "cap"] }];
    const redirects = [{ queries: ["delivery"], url: "/pages/delivery" }];
    const saved = { rules: [shared, other], synonyms, redirects };
    expect((await shop.send("PUT", "rules/draft", saved)).status).toBe(200);
    await openSummer(shop);
    await waitForOrder(COAT, LINEN, COTTON, HAT, BELT);
    await page.getByText("Both").waitFor();
    await card(COAT).getByText("Pinned", { exact: true }).waitFor();
    expect(await ruleOf(COAT).inputValue()).toBe("");
    // The rule of this list alone comes first.
    await ruleOf(HAT).selectOption("Pin");
    await waitForOrder(HAT, COAT, LINEN, COTTON, BELT);
    expect(await shop.draft()).toMatchObject({
      rules: [{ collections: [SUMMER], pin: [product(3)] }, shared, other],
      synonyms,
      redirects,
    });
  });

  it("keeps the change of a different person", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await waitForOrder(...USUAL);
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await ruleOf(HAT).selectOption("Pin");
    await told("alert", "different person");
    await waitForOrder(BELT, LINEN, COTTON, HAT, COAT);
    expect(await ruleOf(HAT).inputValue()).toBe("");
    await ruleOf(HAT).selectOption("Pin");
    await waitForOrder(BELT, HAT, LINEN, COTTON, COAT);
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("tells about a lost change until the person makes a change, also after a publication", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await waitForOrder(...USUAL);
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await ruleOf(HAT).selectOption("Pin");
    const lost = "your last changes are not saved";
    await told("alert", lost);
    // A click that comes before the person reads the alert.
    await button("Publish").click();
    await told("status", "Published");
    await told("alert", lost);
    // An alert about a publication goes away with the next one.
    await shop.save([{ collections: [SUMMER], pin: [product(5)] }]);
    await ruleOf(HAT).selectOption("Pin");
    await waitForOrder(COAT, LINEN, COTTON, HAT, BELT);
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await button("Publish").click();
    await told("alert", "nothing is published");
    await button("Publish").click();
    await told("status", "Published");
    await told("alert", lost);
    await ruleOf(HAT).selectOption("Pin");
    await waitForOrder(BELT, HAT, LINEN, COTTON, COAT);
    expect(await page.getByRole("alert").count()).toBe(0);
    // The alert is about this list, so it does not stay on a different one.
    await shop.save([{ collections: [SUMMER], pin: [product(5)] }]);
    await ruleOf(LINEN).selectOption("Pin");
    await told("alert", lost);
    await button(/^Winter/).click();
    await waitForOrder(HAT, COAT);
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("tells about a lost change also when the publication before it failed", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], pin: [product(5)] }]);
    await openSummer(shop);
    await waitForOrder(COAT, LINEN, COTTON, HAT, BELT);
    const release = await hold("**/v1/rules/publish");
    await button("Publish").click();
    await ruleOf(HAT).selectOption("Pin");
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    release();
    // The server refuses the publication and then the change.
    await waitForOrder(BELT, LINEN, COTTON, HAT, COAT);
    await told("alert", "your last changes are not saved");
    expect(await page.getByRole("alert").count()).toBe(1);
  });

  it("shows the rules of a different person and the alert before the next click", async () => {
    const shop = await newShop();
    const makeBusy = await prepareBusy(page);
    await openSummer(shop);
    await waitForOrder(...USUAL);
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await makeBusy();
    const answered = waitForList();
    await ruleOf(HAT).selectOption("Pin");
    await answered;
    // Without a wait, because “Publish” sends these rules from now on.
    expect(await titles()).toEqual([BELT, LINEN, COTTON, HAT, COAT]);
    expect(await page.getByRole("alert").allTextContents()).toEqual([
      expect.stringContaining("different person"),
    ]);
  });

  it("saves all actions of a fast person, also when the server is slow", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await page.route("**/v1/rules/draft", async (route) => {
      await setTimeout(300);
      await route.continue();
    });
    for (const title of [HAT, BELT, COAT]) await ruleOf(title).selectOption("Pin");
    await ruleOf(LINEN).selectOption("Hide");
    await button("Publish").click();
    await waitForOrder(HAT, BELT, COAT, COTTON);
    await told("status", "Published");
    expect(await page.getByRole("alert").count()).toBe(0);
    expect(await shop.draft()).toMatchObject({
      published: true,
      rules: [{ pin: [HAT, BELT, COAT].map(idOf), hide: [{ products: [product(1)] }] }],
    });
  });

  it("saves no waiting action over the change of a different person", async () => {
    const shop = await newShop();
    await openSummer(shop);
    let saves = 0;
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/v1/rules/draft", async (route) => {
      // The different person saves between the first and the second save of this page.
      if (route.request().method() === "PUT" && ++saves === 2) await released;
      await route.continue();
    });
    for (const title of [HAT, BELT, COAT]) await ruleOf(title).selectOption("Pin");
    await button("Publish").click();
    await vi.waitFor(() => expect(saves).toBe(2), WAIT);
    const theirs = [{ collections: [SUMMER], hide: [{ products: [product(1)] }] }];
    await shop.save(theirs);
    release();
    await told("alert", "different person");
    await waitForOrder(COTTON, HAT, BELT, COAT);
    // Time for the requests that must not occur.
    await setTimeout(300);
    expect(saves).toBe(2);
    expect(await shop.draft()).toMatchObject({ published: false, rules: theirs });
  });

  it("publishes nothing when the save before it failed", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await openSummer(shop);
    await page.route("**/v1/rules/draft", async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      await setTimeout(300);
      await route.abort();
    });
    await ruleOf(HAT).selectOption("Pin");
    await button("Publish").click();
    await told("alert", "The server does not answer");
    await setTimeout(300);
    expect((await shop.draft()).published).toBe(false);
  });

  it("tells why a change of a very large draft is not saved", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await page.route("**/v1/rules/draft", (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({ status: 413, json: { error: "The request is too large" } })
        : route.continue(),
    );
    await ruleOf(HAT).selectOption("Pin");
    await told("alert", /not saved.*1 MB/);
  });

  it("tells that a change is lost when the server is busy", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await page.route("**/v1/rules/draft", (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({ status: 503, json: { error: "The service is busy. Try again later." } })
        : route.continue(),
    );
    await ruleOf(HAT).selectOption("Pin");
    await told("alert", "The service is busy. Try again later. Your last changes can be lost.");
    await waitForOrder(LINEN, COTTON, HAT, BELT, COAT);
    // The person makes the change again, and the text goes away.
    await page.unroute("**/v1/rules/draft");
    await ruleOf(HAT).selectOption("Pin");
    await waitForOrder(HAT, LINEN, COTTON, BELT, COAT);
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("does not publish the change of a different person that this page did not show", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await openSummer(shop);
    await shop.save([{ collections: [SUMMER], pin: [product(5)] }]);
    await button("Publish").click();
    await told("alert", "different person");
    await waitForOrder(COAT, LINEN, COTTON, HAT, BELT);
    expect((await shop.draft()).published).toBe(false);
    await button("Publish").click();
    await told("status", "Published");
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("does not publish the change of a different person that came with the next list", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await openSummer(shop);
    await waitForOrder(BELT, LINEN, COTTON, HAT, COAT);
    const release = await hold("**/v1/preview/**");
    await shop.save([{ collections: [SUMMER], hide: [{ products: [product(1)] }] }]);
    // "Summer" stays on the page until "Winter" comes.
    await button(/^Winter/).click();
    await button("Publish").click();
    release();
    await told("alert", "different person");
    await waitForOrder(HAT, COAT);
    expect((await shop.draft()).published).toBe(false);
  });

  it("does not publish the change of a different person that came after the own save", async () => {
    const shop = await newShop();
    await openSummer(shop);
    const release = await hold("**/v1/preview/**");
    await ruleOf(HAT).selectOption("Pin");
    await button("Publish").click();
    await vi.waitFor(async () => expect((await shop.draft()).rules).toHaveLength(1), WAIT);
    await shop.save([{ collections: [SUMMER], hide: [{ products: [product(1)] }] }]);
    release();
    await told("alert", "different person");
    await waitForOrder(COTTON, HAT, BELT, COAT);
    expect((await shop.draft()).published).toBe(false);
  });

  it("publishes only the changes before the button", async () => {
    const shop = await newShop();
    await openSummer(shop);
    const release = await hold("**/v1/rules/draft");
    // The first save waits, so the second change waits in the page.
    await ruleOf(HAT).selectOption("Pin");
    await ruleOf(BELT).selectOption("Pin");
    await button("Publish").click();
    await ruleOf(COAT).selectOption("Pin");
    release();
    await waitForOrder(HAT, BELT, COAT, LINEN, COTTON);
    const before = [product(3), product(4)];
    await vi.waitFor(
      async () => expect(await shop.published()).toMatchObject([{ pin: before }]),
      WAIT,
    );
    expect(await shop.draft()).toMatchObject({
      published: false,
      rules: [{ pin: [...before, product(5)] }],
    });
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it.each([
    ["market", () => page.getByLabel("Market").selectOption({ index: 1 })],
    ["collection", () => button(/^Winter/).click()],
  ])(
    "does not keep the old list after the selection of a different %s when the save and the read fail",
    async (_, select) => {
      await openSummer(await newShop());
      await waitForOrder(...USUAL);
      const release = await hold("**/v1/preview/**");
      await select();
      // The old list stays until the new one comes, so the person can still change it.
      await ruleOf(HAT).selectOption("Pin");
      for (const address of ["**/v1/preview/**", "**/v1/rules/draft"]) {
        await page.route(address, (route) => route.abort());
      }
      release();
      await told("alert", "Your last changes can be lost");
      expect(await cards().count()).toBe(0);
    },
  );

  it("keeps an action that the person does while the list comes again", async () => {
    const shop = await newShop();
    await openSummer(shop);
    const release = await hold("**/v1/preview/**");
    await ruleOf(HAT).selectOption("Pin");
    await vi.waitFor(async () => expect((await shop.draft()).rules).toHaveLength(1), WAIT);
    // The answer for the first action does not have the second one.
    await ruleOf(BELT).selectOption("Pin");
    release();
    await waitForOrder(HAT, BELT, LINEN, COTTON, COAT);
    expect((await shop.draft()).rules).toMatchObject([{ pin: [product(3), product(4)] }]);
  });

  it("tells when the server cannot publish", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await openSummer(shop);
    await page.route("**/v1/rules/publish", (route) => route.abort());
    await button("Publish").click();
    await told("alert", "The server does not answer");
    await page.unroute("**/v1/rules/publish");
    await button("Publish").click();
    await told("status", "Published");
  });

  it("asks the person before the page closes with a change that is not saved", async () => {
    const shop = await newShop();
    await openSummer(shop);
    const questions: string[] = [];
    page.on("dialog", async (dialog) => {
      questions.push(dialog.type());
      await dialog.dismiss();
    });
    const release = await hold("**/v1/rules/draft");
    await ruleOf(HAT).selectOption("Pin");
    // The person stays on the page.
    await page.evaluate(() => location.reload());
    await vi.waitFor(() => expect(questions).toEqual(["beforeunload"]), WAIT);
    release();
    await waitForOrder(HAT, LINEN, COTTON, BELT, COAT);
    await page.reload();
    await button(/^Summer/).click();
    await waitForOrder(HAT, LINEN, COTTON, BELT, COAT);
    expect(questions).toHaveLength(1);
  });

  it.each([
    ["a publication waits", "**/v1/preview/**", "Publish"],
    ["a different view is open", "**/v1/rules/draft", "People and keys"],
  ])("asks the person before the page closes while %s", async (_, address, name) => {
    const shop = await newShop();
    await openSummer(shop);
    const questions: string[] = [];
    page.on("dialog", async (dialog) => {
      questions.push(dialog.type());
      await dialog.dismiss();
    });
    const release = await hold(address);
    await ruleOf(HAT).selectOption("Pin");
    if (name === "Publish") {
      await vi.waitFor(async () => expect((await shop.draft()).rules).toHaveLength(1), WAIT);
    }
    await button(name).click();
    await page.evaluate(() => location.reload());
    await vi.waitFor(() => expect(questions).toEqual(["beforeunload"]), WAIT);
    release();
    await vi.waitFor(async () => {
      const { published, rules } = await shop.draft();
      expect({ published, rules }).toMatchObject({
        published: name === "Publish",
        rules: [{ pin: [product(3)] }],
      });
    }, WAIT);
  });

  it("publishes nothing when a save failed, also while the page reads the list again", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await openSummer(shop);
    await waitForOrder(BELT, LINEN, COTTON, HAT, COAT);
    await page.route("**/v1/rules/draft", (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({ status: 500, json: { error: "A fault" } })
        : route.continue(),
    );
    const release = await hold("**/v1/preview/**");
    const failed = page.waitForResponse("**/v1/rules/draft");
    await ruleOf(HAT).selectOption("Pin");
    await failed;
    await button("Publish").click();
    release();
    await told("alert", "A fault");
    // Time for the request that must not occur.
    await setTimeout(300);
    expect((await shop.draft()).published).toBe(false);
    // Nothing waits now, so the browser does not ask.
    const questions: string[] = [];
    page.on("dialog", async (dialog) => {
      questions.push(dialog.type());
      await dialog.accept();
    });
    await page.reload();
    await button(/^Summer/).waitFor();
    expect(questions).toEqual([]);
  });

  it("tells that a change failed when the person already sees a different view", async () => {
    const shop = await newShop();
    await openSummer(shop);
    const release = await hold("**/v1/rules/draft");
    await ruleOf(HAT).selectOption("Pin");
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await button("People and keys").click();
    await cards().first().waitFor({ state: "detached" });
    release();
    await told("alert", /“Merchandising”.*different person/);
  });

  it("tells that nothing is published when the person opens a different view during the answer", async () => {
    const shop = await newShop();
    await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
    await openSummer(shop);
    await shop.save([{ collections: [SUMMER], pin: [product(3)] }]);
    const release = await hold("**/v1/preview/**");
    const reads = page.waitForRequest("**/v1/preview/**");
    await button("Publish").click();
    await reads;
    await button("People and keys").click();
    await cards().first().waitFor({ state: "detached" });
    release();
    await told("alert", /“Merchandising”.*nothing is published/);
  });

  it("waits for the own save of a different view, and does not call it a different person", async () => {
    const shop = await newShop();
    await openSummer(shop);
    const release = await hold("**/v1/rules/draft");
    await ruleOf(HAT).selectOption("Pin");
    await button("People and keys").click();
    await button("Merchandising").click();
    await button(/^Summer/).click();
    // Time for an answer with the old draft.
    await setTimeout(500);
    release();
    await waitForOrder(HAT, LINEN, COTTON, BELT, COAT);
    await ruleOf(BELT).selectOption("Pin");
    await waitForOrder(HAT, BELT, LINEN, COTTON, COAT);
    expect(await page.getByRole("alert").count()).toBe(0);
  });

  it("shows the old state when the server does not answer", async () => {
    const shop = await newShop();
    await openSummer(shop);
    await page.route("**/v1/rules/draft", (route) => route.abort());
    await ruleOf(HAT).selectOption("Pin");
    await told("alert", "The server does not answer");
    expect(await ruleOf(HAT).inputValue()).toBe("");
    await page.unroute("**/v1/rules/draft");
    await ruleOf(HAT).selectOption("Pin");
    await waitForOrder(HAT, LINEN, COTTON, BELT, COAT);
  });

  it("does not show the old list when the list that the person selected does not come", async () => {
    await openSummer(await newShop());
    await page.route("**/v1/preview/**", (route) => route.fulfill({ status: 503, body: "{}" }));
    await button(/^Winter/).click();
    await page.getByRole("alert").waitFor();
    expect(await page.getByRole("heading", { name: "Summer" }).count()).toBe(0);
    expect(await cards().count()).toBe(0);
    await page.unroute("**/v1/preview/**");
    await button(/^Winter/).click();
    await waitForOrder(HAT, COAT);
    expect(await page.getByRole("alert").count()).toBe(0);

    // The prices of the old market must not stay below the name of the new one.
    await page.route("**/v1/preview/**", (route) => route.fulfill({ status: 503, body: "{}" }));
    await page.getByRole("combobox", { name: "Market" }).selectOption({ label: "USD: CA, US" });
    await page.getByRole("alert").waitFor();
    expect(await cards().count()).toBe(0);
  });
});

it("shows the people on a different view, also after the page loads again", async () => {
  await open(await newShop());
  await page.getByLabel("Find a collection").waitFor();
  const people = page.getByRole("region", { name: "People" });
  expect(await people.count()).toBe(0);
  await button("People and keys").click();
  await people.getByRole("table").waitFor();
  await page.getByRole("region", { name: "API keys" }).waitFor();
  expect(await page.getByLabel("Find a collection").count()).toBe(0);
  await page.reload();
  await people.getByRole("table").waitFor();
  await button("Merchandising").click();
  await page.getByLabel("Find a collection").waitFor();
});

it("shows more products of a long list, and pins one of them", async () => {
  const products = Array.from({ length: 130 }, (_, index) => ({
    id: index + 1,
    title: `Shirt ${index + 1}`,
  }));
  const shop = await newShop({
    products,
    collections: [{ id: 1, title: "Summer", productIds: products.map(({ id }) => id) }],
  });
  await openSummer(shop);
  await vi.waitUntil(async () => (await titles()).length === 100, WAIT);
  await page.getByText("100 of 130 products").waitFor();
  await button("Show more products").focus();
  await page.keyboard.press("Enter");
  await vi.waitUntil(async () => (await titles()).length === 130, WAIT);
  expect(await button("Show more products").count()).toBe(0);
  // The button went away, so the next Tab key must continue at the end of the list.
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  await vi.waitFor(async () => expect(await focused()).toBe("These are all products."), WAIT);
  await ruleOf("Shirt 130").selectOption("Pin");
  await vi.waitUntil(async () => (await titles())[0] === "Shirt 130", WAIT);
  expect((await titles()).length).toBe(130);
});

it("shows a viewer the products and the rules, but no action", async () => {
  const shop = await newShop();
  const hide = [{ products: [product(2)] }];
  const boost = [{ filter: "vendor", values: ["Bolt"] }];
  await shop.save([{ collections: [SUMMER], pin: [product(4), product(6)], hide, boost }]);
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const answer = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; isYou: boolean }[] };
  const path = `/v1/people/${people.find(({ isYou }) => !isYou)?.id}`;
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  expect((await server.asMerchant(shop.domain, path, init)).status).toBe(200);
  // The list of the first steps has its own test.
  await server.asMerchant(shop.domain, "/shopify/first-steps", { method: "DELETE" }, VIEWER);

  await openSummer(shop, VIEWER);
  await waitForOrder(BELT, HAT, COAT, LINEN);
  await card(BELT).getByText("Pinned", { exact: true }).waitFor();
  for (const [name, text] of [
    ["Pinned, but not in this list", "Draft scarf"],
    ["Hidden products", COTTON],
    ["Rules for many products", "Bolt"],
  ] as const) {
    await page.getByRole("list", { name }).getByText(text).waitFor();
  }
  // Only the lists that the person can open, and the menu.
  const others = [page.getByRole("navigation"), page.getByRole("list", { name: "Collections" })];
  const inOthers = await Promise.all(others.map((one) => one.getByRole("button").count()));
  const all = inOthers.reduce((sum, count) => sum + count, 1);
  expect(await page.getByRole("button").count(), "with the button of the search").toBe(all);
  expect(await cards().getByRole("combobox").count()).toBe(0);
  expect(await page.getByRole("form", { name: "Add a rule for many products" }).count()).toBe(0);
  await card(COAT).dragTo(card(BELT));
  await page.waitForTimeout(200);
  expect(await titles()).toEqual([BELT, HAT, COAT, LINEN]);
});

it("operates on a phone", async () => {
  const shop = await newShop();
  await page.setViewportSize({ width: 320, height: 640 });
  await openSummer(shop);
  await ruleOf(HAT).selectOption("Pin");
  await waitForOrder(HAT, LINEN, COTTON, BELT, COAT);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(320);
  const heights = await page
    .getByRole("combobox")
    .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
  expect(Math.min(...heights), "a finger needs some space").toBeGreaterThanOrEqual(24);
});

it("does not hide the control with the focus below the bar on a phone", async () => {
  const shop = await newShop();
  await shop.save([{ collections: [SUMMER], pin: [product(4)] }]);
  await page.setViewportSize({ width: 360, height: 640 });
  await openSummer(shop);
  await shop.save([{ collections: [SUMMER], pin: [product(5)] }]);
  // The alert makes the bar higher.
  await button("Publish").click();
  await told("alert", "different person");
  await waitForOrder(COAT, LINEN, COTTON, HAT, BELT);
  await ruleOf(BELT).focus();
  const hidden: string[] = [];
  for (let steps = 0; steps < 30; steps++) {
    await page.keyboard.press("Shift+Tab");
    const { name, isHidden } = await page.evaluate(() => {
      const one = document.activeElement as HTMLElement;
      const { left, top, width } = one.getBoundingClientRect();
      const above = document.elementFromPoint(left + width / 2, top + 2);
      const name = one.getAttribute("aria-label") ?? one.textContent ?? "";
      return { name, isHidden: above?.closest(".bar") != null && one.closest(".bar") === null };
    });
    if (isHidden) hidden.push(name);
    if (name === `Rule for ${COAT}`) break;
  }
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
    `Rule for ${COAT}`,
  );
  expect(hidden).toEqual([]);
});
