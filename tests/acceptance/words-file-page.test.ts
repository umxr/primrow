// UMA-377: a person adds many synonyms and redirects from one CSV file, in a real browser.
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { buildPages, openInShopify, startBrowser } from "./browser.ts";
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
const BYTE_ORDER_MARK = "\ufeff";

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
async function openBrowser(locale = "en-GB") {
  await context?.close();
  context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale });
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on("pageerror", (error) => errors.push(error.message));
}
beforeEach(async () => {
  errors = [];
  await openBrowser();
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

type List = "Synonyms" | "Redirects";
interface Draft {
  version: number;
  published: boolean;
  rules: object[];
  synonyms?: object[];
  redirects?: object[];
}

const section = (name: List) => page.getByRole("region", { name });
const told = (role: "alert" | "status", text: string | RegExp) =>
  page.getByRole(role).filter({ hasText: text }).waitFor();
const addButton = (name: List) =>
  section(name).getByRole("button", { name: /^Add .*to the draft$/ });
const rowsOf = (name: List) =>
  section(name).getByRole("list", { name, exact: true }).locator("span").allTextContents();
const faultsOf = (name: List) =>
  section(name)
    .getByRole("list", { name: "Rows with an error" })
    .getByRole("listitem")
    .allTextContents();
/** What the page tells about the selected file. */
const waitForResult = (name: List, result: { new: number; known: number; faults: number }) =>
  section(name)
    .getByRole("status")
    .filter({
      hasText: `New: ${result.new}. Exist already: ${result.known}. With an error: ${result.faults}.`,
    })
    .waitFor();

async function newShop() {
  const shop = await installShop(server, shopify, `words-file-${++shops}.myshopify.com`, {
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
  const draft = async () => (await (await shop.send("GET", "rules/draft")).json()) as Draft;
  const save = async (data: object) =>
    expect((await shop.send("PUT", "rules/draft", { rules: RULES, ...data })).status).toBe(200);
  const find = async (q: string) =>
    (await shop.get("search", { q })).products.map(({ id }) => Number(id.split("/").pop()));
  const pageOf = async (q: string) =>
    ((await shop.get("search", { q })) as { redirect?: string }).redirect;
  return { ...shop, draft, save, find, pageOf };
}
async function open({ domain }: Shop, user?: string) {
  await openInShopify(page, server, domain, user);
  await page.getByRole("button", { name: "Synonyms and redirects" }).click();
  await section("Synonyms").waitFor();
}
async function select(name: List, content: string | Buffer, file = "words.csv") {
  const input = section(name).getByLabel("CSV file");
  if (!(await input.isVisible())) {
    await section(name).getByText(`Add many ${name.toLowerCase()} from a file`).click();
  }
  await input.setInputFiles({ name: file, mimeType: "text/csv", buffer: Buffer.from(content) });
}
async function download(name: List) {
  if (!(await section(name).getByLabel("CSV file").isVisible())) {
    await section(name).getByText(`Add many ${name.toLowerCase()} from a file`).click();
  }
  const started = page.waitForEvent("download");
  await section(name)
    .getByRole("link", { name: `Download your ${name.toLowerCase()}` })
    .click();
  const file = await started;
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
}

it("shows what a file does, and shoppers get the synonyms only after the publication", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["hat", "cap"] }] });
  const before = await shop.draft();
  await open(shop);
  await select(
    "Synonyms",
    'Search texts,Also finds\n"sofa, couch",\n"hat, cap",\nlaptop,"notebook, portable computer"\n',
  );
  await waitForResult("Synonyms", { new: 2, known: 1, faults: 0 });
  await section("Synonyms").getByText("Show the new synonyms").click();
  await section("Synonyms")
    .getByText("Row 4: laptop → notebook, portable computer", { exact: true })
    .waitFor();
  expect(await shop.draft(), "before the person agrees").toEqual(before);

  await addButton("Synonyms").focus();
  await page.keyboard.press("Enter");
  await waitForResult("Synonyms", { new: 0, known: 3, faults: 0 });
  expect(await rowsOf("Synonyms")).toEqual([
    "hat = cap",
    "sofa = couch",
    "laptop → notebook, portable computer",
  ]);
  // The button went away. Without this, the next Tab key starts at the top of the page.
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  expect(await shop.draft()).toMatchObject({
    published: false,
    rules: RULES,
    synonyms: [
      { words: ["hat", "cap"] },
      { words: ["sofa", "couch"] },
      { from: ["laptop"], to: ["notebook", "portable computer"] },
    ],
  });
  expect(await shop.find("laptop"), "before the person publishes").toEqual([]);

  await page.getByRole("button", { name: "Publish" }).click();
  await told("status", "Published");
  await vi.waitFor(async () => expect(await shop.find("laptop")).toEqual([3]), IN_TIME);
  expect((await shop.find("couch")).toSorted()).toEqual([1, 2]);
});

it("adds redirects, and a shopper gets the page after the publication", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["hat", "cap"] }] });
  await open(shop);
  await select(
    "Redirects",
    'Search texts,Page\n"delivery, shipping costs",/pages/delivery\nreturns,https://help.example.com/returns\n',
  );
  await waitForResult("Redirects", { new: 2, known: 0, faults: 0 });
  await addButton("Redirects").click();
  await waitForResult("Redirects", { new: 0, known: 2, faults: 0 });
  expect(await shop.draft()).toMatchObject({
    rules: RULES,
    synonyms: [{ words: ["hat", "cap"] }],
    redirects: [
      { queries: ["delivery", "shipping costs"], url: "/pages/delivery" },
      { queries: ["returns"], url: "https://help.example.com/returns" },
    ],
  });
  expect(await shop.pageOf("delivery"), "before the person publishes").toBeUndefined();
  await page.getByRole("button", { name: "Publish" }).click();
  await told("status", "Published");
  await vi.waitFor(
    async () => expect(await shop.pageOf("Shipping costs")).toBe("/pages/delivery"),
    IN_TIME,
  );
});

it("changes nothing for a file with errors until the person adds only the good rows", async () => {
  const shop = await newShop();
  // The third text of "sofa" to the eleventh are in the draft.
  const words = (first: number, count: number) =>
    Array.from({ length: count }, (_, place) => `seat${first + place}`);
  await shop.save({ synonyms: [{ from: ["sofa"], to: words(1, 9) }] });
  const before = await shop.draft();
  await open(shop);
  await select(
    "Synonyms",
    [
      "Search texts,Also finds",
      "sofa,seat10", // 2: the tenth and last one
      "Sofas,seat11", // 3: a plural is the same text for a shopper
      "", // 4
      "lonely,", // 5
      "one two three four five six,bench", // 6
      `${"a".repeat(101)},bench`, // 7
      "&&&,bench", // 8
      ",bench", // 9
      `"${words(1, 12).join(", ")}",`, // 10
      "stool,bench,chair", // 11
      "br\ufffdken,bench", // 12
      '"stool, bench",', // 13
    ].join("\n"),
  );
  await waitForResult("Synonyms", { new: 2, known: 0, faults: 9 });
  const faults = await faultsOf("Synonyms");
  const expected: [row: number, reason: RegExp][] = [
    [3, /10 synonyms at most/],
    [5, /two texts/],
    [6, /5 words at most/],
    [7, /100 characters at most/],
    [8, /no word/],
    [9, /one text/],
    [10, /11 texts at most/],
    [11, /more cells/],
    [12, /broken/],
  ];
  expect(faults).toHaveLength(expected.length);
  for (const [place, [row, reason]] of expected.entries()) {
    expect(faults[place]).toMatch(new RegExp(`^Row ${row}: `));
    expect(faults[place]).toMatch(reason);
    // The name of the place in the request tells the person nothing.
    expect(faults[place]).not.toMatch(/synonyms\.|expected|invalid/i);
  }
  await sleep(300);
  expect(await shop.draft()).toEqual(before);

  expect(await addButton("Synonyms").textContent()).toMatch(/only the 2 good/);
  await addButton("Synonyms").click();
  // The rows with an error stay on the page, because the person must correct them.
  await waitForResult("Synonyms", { new: 0, known: 2, faults: 9 });
  expect((await shop.draft()).synonyms).toEqual([
    { from: ["sofa"], to: words(1, 9) },
    { from: ["sofa"], to: ["seat10"] },
    { words: ["stool", "bench"] },
  ]);
});

it("tells the row of a redirect that the store cannot have", async () => {
  const shop = await newShop();
  await shop.save({ redirects: [{ queries: ["delivery"], url: "/pages/delivery" }] });
  const before = await shop.draft();
  await open(shop);
  await select(
    "Redirects",
    [
      "Search texts,Page",
      "Delivery,/pages/other", // 2: the draft has a page for it
      "returns,/pages/returns", // 3
      '"refund, returns",/pages/refund', // 4: the file has a page for it
      "sizes,javascript:alert(1)", // 5
      "sizes,", // 6
      ",/pages/sizes", // 7
      `"${Array.from({ length: 51 }, (_, place) => `text${place}`).join(", ")}",/pages/sizes`, // 8
      "delivery,/pages/delivery", // 9
    ].join("\n"),
  );
  await waitForResult("Redirects", { new: 1, known: 1, faults: 6 });
  const faults = await faultsOf("Redirects");
  expect(faults).toEqual([
    expect.stringMatching(/^Row 2: .*“Delivery”.*different redirect/),
    expect.stringMatching(/^Row 4: .*“returns”.*different redirect/),
    expect.stringMatching(/^Row 5: .*must start with "\/" or "https:\/\/"/),
    expect.stringMatching(/^Row 6: .*empty/),
    expect.stringMatching(/^Row 7: .*one text/),
    expect.stringMatching(/^Row 8: .*50 texts at most/),
  ]);
  expect(await shop.draft()).toEqual(before);
});

it("reads the file of a German Excel", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  await select(
    "Synonyms",
    `${BYTE_ORDER_MARK}${[
      "Search texts;Also finds",
      "Kühlschrank, Kühlgerät;",
      ";",
      '"1,5 Liter,Magnum";',
      '"""Zoll""; Maß";"Größe\r\n, Länge"',
      ";",
      "",
    ].join("\r\n")}`,
  );
  await waitForResult("Synonyms", { new: 3, known: 0, faults: 0 });
  await addButton("Synonyms").click();
  await waitForResult("Synonyms", { new: 0, known: 3, faults: 0 });
  expect((await shop.draft()).synonyms).toEqual([
    { words: ["Kühlschrank", "Kühlgerät"] },
    { words: ["1,5 Liter", "Magnum"] },
    { from: ['"Zoll"; Maß'], to: ["Größe", "Länge"] },
  ]);
});

it("adds nothing when a person adds the same file again", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  const synonyms = 'Search texts,Also finds\n"sofa, couch",\nlaptop,notebook\nlaptop,notebook\n';
  const redirects = 'Search texts,Page\n"delivery, shipping",/pages/delivery\n';
  await select("Synonyms", synonyms);
  // One of them is in the file two times.
  await waitForResult("Synonyms", { new: 2, known: 1, faults: 0 });
  await addButton("Synonyms").click();
  await waitForResult("Synonyms", { new: 0, known: 3, faults: 0 });
  await select("Redirects", redirects);
  await addButton("Redirects").click();
  await waitForResult("Redirects", { new: 0, known: 1, faults: 0 });
  const before = await shop.draft();
  expect(before.synonyms).toHaveLength(2);

  await page.reload();
  await select("Synonyms", synonyms);
  await waitForResult("Synonyms", { new: 0, known: 3, faults: 0 });
  // The order and the capital letters make no difference for a shopper.
  await select("Redirects", 'Search texts,Page\n"Shipping, Delivery",/pages/delivery\n');
  await waitForResult("Redirects", { new: 0, known: 1, faults: 0 });
  expect(await addButton("Synonyms").count()).toBe(0);
  expect(await addButton("Redirects").count()).toBe(0);
  expect(await shop.draft()).toEqual(before);
});

/** One store for all of these files, because none of them changes it. */
let unchanged: ReturnType<typeof newShop> | undefined;
it.each<[string, string | Buffer, RegExp]>([
  [
    "is not in UTF-8",
    Buffer.from("Search texts,Also finds\nK\xfchlschrank,x\n", "latin1"),
    /UTF-8/,
  ],
  ["is a workbook of Excel", Buffer.from([0x50, 0x4b, 3, 4, 0x14, 0, 0xff, 0xfe]), /CSV/],
  ["has no names in the first row", "sofa,couch\n", /first row.*“Search texts”.*“Also finds”/],
  ["is for the other list", "Search texts,Page\ndelivery,/pages/delivery\n", /“Also finds”/],
  ["has a column more", "Search texts,Also finds,Notes\nsofa,couch,x\n", /“Notes”/],
  [
    "has a quote without an end",
    'Search texts,Also finds\nhat,cap\n"sofa,couch\n',
    /row 3.*quote/i,
  ],
  ["has no entries", "Search texts,Also finds\n,\n", /no entries/],
  [
    "has more rows than a store can have",
    `Search texts,Also finds\n${"sofa,couch\n".repeat(1001)}`,
    /1,000/,
  ],
  ["is very large", `Search texts,Also finds\n${"x".repeat(1_100_000)}`, /too large/],
  [
    // The request has more characters than the file.
    "is smaller than 1 MB, but has very many rows",
    `Search texts,Also finds\n${"sofa,couch\n".repeat(40_000)}`,
    /too large.*smaller files.*1,000 entries/,
  ],
])("explains why it cannot use a file that %s", async (_, content, reason) => {
  unchanged ??= newShop();
  const shop = await unchanged;
  await shop.save({ synonyms: [{ words: ["hat", "cap"] }] });
  const before = await shop.draft();
  await open(shop);
  await select("Synonyms", content);
  const alert = section("Synonyms").getByRole("alert");
  await alert.waitFor();
  expect(await alert.textContent()).toMatch(reason);
  expect(await addButton("Synonyms").count()).toBe(0);
  expect(await shop.draft()).toEqual(before);
  // The person corrects the file and selects it again. It has the same name.
  await select("Synonyms", "Search texts,Also finds\nsofa,couch\n");
  await waitForResult("Synonyms", { new: 1, known: 0, faults: 0 });
  expect(await alert.count()).toBe(0);
});

it("adds 500 synonyms in less than one minute, and the page stays usable", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  const rows = Array.from({ length: 500 }, (_, place) => `"word${place}, other${place}",`);
  const start = performance.now();
  await select("Synonyms", ["Search texts,Also finds", ...rows].join("\r\n"));
  await waitForResult("Synonyms", { new: 500, known: 0, faults: 0 });
  await addButton("Synonyms").click();
  await waitForResult("Synonyms", { new: 0, known: 500, faults: 0 });
  expect((await shop.draft()).synonyms).toHaveLength(500);
  // Much less than the minute that a person accepts, so that a slow computer also passes.
  expect(performance.now() - start).toBeLessThan(20_000);

  const words = section("Synonyms").getByRole("textbox", { name: "Texts that mean the same" });
  await words.fill("sofa, couch");
  await page.keyboard.press("Enter");
  await vi.waitFor(async () => expect(await rowsOf("Synonyms")).toHaveLength(501), WAIT);
  await section("Synonyms").getByRole("button", { name: "Remove: word0 = other0" }).click();
  await vi.waitFor(async () => expect(await rowsOf("Synonyms")).toHaveLength(500), WAIT);
  // The numbers of the open file follow the draft.
  await waitForResult("Synonyms", { new: 1, known: 499, faults: 0 });
});

it("adds nothing over the change of a different person, and examines the file again", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  await select("Synonyms", "Search texts,Also finds\nsofa,couch\nhat,cap\n");
  await waitForResult("Synonyms", { new: 2, known: 0, faults: 0 });
  const theirs = { from: ["hat"], to: ["cap"] };
  await shop.save({ synonyms: [theirs] });
  await addButton("Synonyms").click();
  await told("alert", "different person");
  await waitForResult("Synonyms", { new: 1, known: 1, faults: 0 });
  expect((await shop.draft()).synonyms).toEqual([theirs]);
  await addButton("Synonyms").click();
  await waitForResult("Synonyms", { new: 0, known: 2, faults: 0 });
  expect((await shop.draft()).synonyms).toEqual([theirs, { from: ["sofa"], to: ["couch"] }]);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("does not speak about lost changes when the page itself adds nothing", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  await section("Synonyms").waitFor();
  const theirs = { words: ["shoe", "boot"] };
  await shop.save({ synonyms: [theirs] });
  await select("Synonyms", "Search texts,Also finds\nsofa,couch\n");
  await waitForResult("Synonyms", { new: 1, known: 0, faults: 0 });
  await addButton("Synonyms").click();
  await told("alert", /^The draft changed .* Look at the new numbers, then add the rows again\.$/);
  expect((await shop.draft()).synonyms).toEqual([theirs]);
});

it("examines the file again when the person asks for it after a failure", async () => {
  const shop = await newShop();
  await shop.save({});
  await open(shop);
  let isBroken = true;
  await page.route("**/v1/rules/draft/check", (route) =>
    isBroken
      ? route.fulfill({ status: 503, json: { error: "The server has a pause." } })
      : route.continue(),
  );
  const again = section("Synonyms").getByRole("button", { name: "Examine the file again" });
  await select("Synonyms", "Search texts,Also finds\nsofa,couch\n");
  await told("alert", "The server has a pause.");
  await again.click();
  await told("alert", "The server has a pause.");
  isBroken = false;
  await again.focus();
  await page.keyboard.press("Enter");
  await waitForResult("Synonyms", { new: 1, known: 0, faults: 0 });
  expect(await page.getByRole("alert").count()).toBe(0);
  expect(await again.count()).toBe(0);
  const focused = page.locator(":focus");
  expect(await focused.textContent(), "the focus stays at the file").toBe("words.csv");

  // The server saves the rows, and only the check after that fails.
  isBroken = true;
  await addButton("Synonyms").click();
  await told("alert", "The server has a pause.");
  expect((await shop.draft()).synonyms).toHaveLength(1);
  expect(await section("Synonyms").getByText("New: ").count(), "an old number").toBe(0);
  expect(await addButton("Synonyms").count()).toBe(0);
  isBroken = false;
  await again.click();
  await waitForResult("Synonyms", { new: 0, known: 1, faults: 0 });
});

it("tells the person that the draft is too large for the rows", async () => {
  const shop = await newShop();
  const long = (name: string) => `/pages/${name}?${"x".repeat(1900)}`;
  const redirects = Array.from({ length: 450 }, (_, place) => ({
    queries: [`old ${place}`],
    url: long(`old-${place}`),
  }));
  await shop.save({ redirects });
  await open(shop);
  const rows = Array.from({ length: 100 }, (_, place) => `new ${place},${long(`new-${place}`)}`);
  await select("Redirects", ["Search texts,Page", ...rows].join("\n"));
  await waitForResult("Redirects", { new: 100, known: 0, faults: 0 });
  await addButton("Redirects").click();
  await told("alert", /not saved.*1 MB/);
  expect((await shop.draft()).redirects).toHaveLength(450);
});

it("adds the entries one time with a double click", async () => {
  const shop = await newShop();
  await shop.save({});
  const { version } = await shop.draft();
  await open(shop);
  await select("Synonyms", "Search texts,Also finds\nsofa,couch\n");
  await addButton("Synonyms").dblclick();
  await waitForResult("Synonyms", { new: 0, known: 1, faults: 0 });
  await sleep(300);
  const draft = await shop.draft();
  expect(draft.synonyms).toHaveLength(1);
  expect(draft.version).toBe(version + 1);
  expect(await page.getByRole("alert").count()).toBe(0);
});

it("gives a file with the present entries, which adds nothing when it comes back", async () => {
  const shop = await newShop();
  const synonyms = [
    { words: ["sofa", "couch"] },
    { from: ["laptop"], to: ["notebook", "portable computer"] },
    { words: ["1,5 Liter", 'the "big" one'] },
    // A program can save a comma in a text. For a shopper, it is a space.
    { words: ["red, blue", "purple"] },
  ];
  const redirects = [{ queries: ["delivery", "shipping costs"], url: "/pages/delivery?a=1,2" }];
  await shop.save({ synonyms, redirects });
  await open(shop);
  const ofSynonyms = await download("Synonyms");
  expect(ofSynonyms.name).toBe("synonyms.csv");
  // Without this mark, Excel shows broken letters.
  expect(ofSynonyms.text.startsWith(BYTE_ORDER_MARK)).toBe(true);
  expect(ofSynonyms.text.split("\r\n")[0]).toMatch(/Search texts"?,"?Also finds/);
  await select("Synonyms", ofSynonyms.text);
  await waitForResult("Synonyms", { new: 0, known: 4, faults: 0 });
  const ofRedirects = await download("Redirects");
  expect(ofRedirects.name).toBe("redirects.csv");
  await select("Redirects", ofRedirects.text);
  await waitForResult("Redirects", { new: 0, known: 1, faults: 0 });
  expect(await shop.draft()).toMatchObject({ synonyms, redirects });

  // Excel in German needs a semicolon.
  await openBrowser("de-DE");
  await open(shop);
  const german = await download("Synonyms");
  expect(german.text.split("\r\n")[0]).toMatch(/Search texts"?;"?Also finds/);
  await select("Synonyms", german.text);
  await waitForResult("Synonyms", { new: 0, known: 4, faults: 0 });
});

it("gives no cell that a table program calculates", async () => {
  const shop = await newShop();
  const dangerous = ['=HYPERLINK("https://example.com")', "+1 800", "-5 cm", "@home"];
  const synonyms = dangerous.map((text) => ({ from: [text], to: [text.toUpperCase(), "good"] }));
  await shop.save({ synonyms });
  await open(shop);
  const { text } = await download("Synonyms");
  const cells = text.replace(BYTE_ORDER_MARK, "").split(/\r\n|(?<="),(?=")/);
  expect(cells.length).toBeGreaterThan(8);
  for (const cell of cells) expect(cell).not.toMatch(/^"?[=+\-@\t\r]/);
  // The protection does not become a part of the text.
  await shop.save({ synonyms: [] });
  await page.reload();
  await select("Synonyms", text);
  await waitForResult("Synonyms", { new: 4, known: 0, faults: 0 });
  await addButton("Synonyms").click();
  await waitForResult("Synonyms", { new: 0, known: 4, faults: 0 });
  const [first] = (await shop.draft()).synonyms as { from: string[] }[];
  expect(first?.from).toEqual([dangerous[0]]);
});

it("offers no download in a frame, because the site around it can block a download", async () => {
  const shop = await newShop();
  await shop.save({});
  const app = `${server.url}/?id_token=${server.idToken(shop.domain, "1")}`;
  await page.route("https://admin.shopify.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<iframe src="${app}" width="1000"></iframe>`,
    }),
  );
  await openInShopify(page, server, shop.domain);
  // Chrome asks a person before a public site opens a page of this computer.
  await context.grantPermissions(["local-network-access"]);
  await page.goto("https://admin.shopify.com/");
  const frame = page.frameLocator("iframe");
  await frame.getByRole("button", { name: "Synonyms and redirects" }).click();
  await frame.getByText("Add many synonyms from a file").click();
  await frame
    .getByRole("region", { name: "Synonyms" })
    .getByLabel("CSV file")
    .setInputFiles({
      name: "words.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Search texts,Also finds\nsofa,couch\n"),
    });
  await frame.getByRole("button", { name: "Add 1 row to the draft" }).waitFor();
  expect(await frame.getByText("Download your").count()).toBe(0);
});

it("lets a viewer add no file", async () => {
  const shop = await newShop();
  await shop.save({ synonyms: [{ words: ["sofa", "couch"] }] });
  expect((await server.openApp(shop.domain, VIEWER)).status).toBe(200);
  const answer = await server.asMerchant(shop.domain, "/v1/people");
  const { people } = (await answer.json()) as { people: { id: string; isYou: boolean }[] };
  const viewer = people.find(({ isYou }) => !isYou);
  const init = { method: "PUT", body: JSON.stringify({ role: "viewer" }) };
  const changed = await server.asMerchant(shop.domain, `/v1/people/${viewer?.id}`, init);
  expect(changed.status).toBe(200);
  await open(shop, VIEWER);
  await vi.waitFor(async () => expect(await rowsOf("Synonyms")).toEqual(["sofa = couch"]), WAIT);
  expect(await page.locator("input[type=file]").count()).toBe(0);
  expect(await page.getByText("from a file").count()).toBe(0);
});

it("examines entries for a program, and saves nothing", async () => {
  const shop = await newShop();
  await shop.save({ redirects: [{ queries: ["delivery"], url: "/pages/delivery" }] });
  const before = await shop.draft();
  const check = async (body: object) => {
    const response = await shop.send("POST", "rules/draft/check", body);
    return { status: response.status, body: await response.json() };
  };
  const fault = { state: "refused", error: expect.stringMatching(/./) };
  expect(
    await check({
      synonyms: [{ words: ["sofa", "couch"] }, { words: ["Couch", "SOFA"] }, { words: 1 }, null],
      redirects: [
        { queries: ["delivery"], url: "/pages/delivery" },
        { queries: ["delivery"], url: "/pages/other" },
      ],
    }),
  ).toEqual({
    status: 200,
    body: {
      version: before.version,
      synonyms: [{ state: "new" }, { state: "known" }, fault, fault],
      redirects: [{ state: "known" }, fault],
    },
  });
  // A copy of a text that a save refuses is not good, and a plural is not a copy in each language.
  expect(
    (
      await check({
        synonyms: [
          { from: ["&&&"], to: ["&&&"] },
          { words: ["sofa", "couch"] },
          { words: ["sofas", "couches"] },
        ],
      })
    ).body,
  ).toMatchObject({ synonyms: [fault, { state: "new" }, { state: "new" }] });
  // The store cannot have more, also when each entry is good.
  const many = Array.from({ length: 1000 }, (_, place) => ({
    queries: [`text ${place}`],
    url: "/pages/text",
  }));
  const { body } = await check({ redirects: many });
  const { redirects } = body as { redirects: { state: string }[] };
  expect(redirects.slice(0, 999).every(({ state }) => state === "new")).toBe(true);
  expect(redirects[999]).toEqual({ state: "refused", error: expect.stringMatching(/1,000/) });
  expect((await check({ redirects: "text" })).status).toBe(400);
  expect((await check({ synonyms: Array(1001).fill({}) })).status).toBe(400);
  expect(await shop.draft()).toEqual(before);
});
