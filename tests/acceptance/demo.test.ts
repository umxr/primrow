// UMA-351: a person who does not know Primrow tries a search, changes a rule and sees the result.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, findPort, type PrimrowServer } from "./primrow-server.ts";

const DEMO = fileURLToPath(new URL("../../apps/demo/", import.meta.url));
const run = promisify(execFile);
const WAIT = { timeout: 5000 };

let database: TestDatabase;
let browser: Browser;
let primrow: PrimrowServer;
let demo: ChildProcess;
let url: string;
let secretKey: string;
let log = "";
/** The titles of the search "coffee" without a rule. */
let coffee: string[];

beforeAll(async () => {
  browser = await startBrowser();
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  const { stdout } = await run(process.execPath, [join(DEMO, "seed.ts")], {
    env: { PATH: process.env.PATH, DATABASE_URL: database.url },
  });
  const settings = Object.fromEntries(stdout.split("\n").map((line) => line.split("=")));
  secretKey = settings.PRIMROW_SECRET_KEY;
  primrow = await createPrimrowServer(database.url, "http://127.0.0.1:1", engine.url);
  await primrow.start();

  const port = await findPort();
  url = `http://127.0.0.1:${port}`;
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "production",
    PORT: String(port),
    VITE_PRIMROW_URL: primrow.url,
    TRUSTED_PROXIES: "1",
    ...settings,
  };
  await run("pnpm", ["build"], { cwd: DEMO, env });
  demo = spawn(process.execPath, ["server.ts"], { cwd: DEMO, env });
  for (const stream of [demo.stdout, demo.stderr]) {
    stream?.on("data", (chunk) => {
      log += chunk;
    });
  }
  const isReady = async () => {
    const answer = await fetch(`${url}/search`);
    expect(await answer.text(), log).toContain("110 products");
  };
  await vi.waitFor(isReady, { timeout: 60_000, interval: 500 });
  const query = { q: "coffee", country: "GB", locale: "en", key: settings.VITE_PRIMROW_KEY };
  const answer = await fetch(`${primrow.url}/v1/search?${new URLSearchParams(query)}`);
  const { products } = (await answer.json()) as { products: { title: string }[] };
  coffee = products.map(({ title }) => title);
  expect(coffee).toHaveLength(6);
}, 300_000);
afterAll(async () => {
  if (demo?.exitCode === null) {
    demo.kill("SIGKILL");
    await once(demo, "exit");
  }
  await Promise.all([browser?.close(), primrow?.crash(), database?.stop()]);
});

let context: BrowserContext;
let page: Page;
let errors: string[];
async function open(options: Parameters<Browser["newContext"]>[0] = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on("pageerror", (error) => errors.push(error.message));
  return { context, page };
}
beforeEach(async () => {
  errors = [];
  ({ context, page } = await open());
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

const go = (path: string, on = page) => on.goto(url + path, { waitUntil: "networkidle" });
const titlesOf = (on: Page) =>
  on.getByRole("list", { name: "Products" }).getByRole("heading").allTextContents();
const waitForTitles = (expected: string[], on = page) =>
  vi.waitFor(async () => expect((await titlesOf(on)).slice(0, expected.length)).toEqual(expected), {
    ...WAIT,
  });
const ruleSwitch = () => page.getByRole("switch", { name: "Use the rule" });
const openFilters = () => page.getByText("Filters and order").click();
const press = (action: string, title: string) =>
  page.getByRole("button", { name: `${action} ${title}`, exact: true }).click();
const without = (...titles: string[]) => coffee.filter((title) => !titles.includes(title));

it("leads a new visitor from the first page to a search", async () => {
  await go("/");
  for (const [text, title] of [
    ["coffee", "Espresso Machine"],
    ["snowbord", "All Mountain Snowboard"],
    ["couch", "Corner Sofa Bed"],
  ] as const) {
    await go("/");
    await page.getByRole("link", { name: text, exact: true }).click();
    await vi.waitFor(async () => expect(await titlesOf(page)).toContain(title), WAIT);
  }
  for (const [name, address] of [
    ["Code", "https://github.com/umxr/primrow"],
    ["Host it yourself", "https://github.com/umxr/primrow#"],
  ] as const) {
    const link = page.getByRole("link", { name });
    expect(await link.getAttribute("href")).toContain(address);
  }
});

it("suggests products, filters them and shows one", async () => {
  await go("/");
  await page.getByRole("combobox", { name: "Search" }).fill("linen sh");
  await page.getByRole("option", { name: "Linen Shirt", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Linen Shirt" }).waitFor();
  await page.getByText("£55.00").waitFor();
  const picture = await fetch(`${url}/pictures/linen-shirt.svg`);
  expect(picture.headers.get("content-type")).toBe("image/svg+xml");
  expect(await picture.text()).toContain("👔");

  await go("/search?q=shirt");
  await openFilters();
  await page.getByRole("checkbox", { name: /^Shirts/ }).check();
  await page.waitForURL(/filter\.type=Shirts/);
  await vi.waitFor(async () => expect(await titlesOf(page)).toHaveLength(3), WAIT);
  for (const path of ["/products/unknown", "/pictures/unknown.svg", "/unknown"]) {
    expect((await fetch(url + path)).status, path).toBe(404);
  }
});

it("shows the same search without and with the rule of the merchant", async () => {
  await go("/search?q=coffee");
  await waitForTitles(coffee);
  await ruleSwitch().click();
  await waitForTitles(["Stoneware Mug Set of 4", ...without("Stoneware Mug Set of 4")]);
  await page.getByText("Boosted", { exact: true }).waitFor();
  await ruleSwitch().click();
  await waitForTitles(coffee);
  expect(await page.getByText("Boosted", { exact: true }).count()).toBe(0);

  // The rule of the merchant has no effect here, and the page tells it.
  await go("/search?q=snowboard");
  await ruleSwitch().click();
  await page.getByText("This rule changes nothing in this list").waitFor();
});

it("lets the visitor make a rule, which operates only for this visitor and does not stay", async () => {
  const [grinder, table, espresso, beans] = [
    "Burr Coffee Grinder",
    "Oak Coffee Table",
    "Espresso Machine",
    "Coffee Beans Dark Roast 1 kg",
  ];
  await go("/search?q=coffee");
  await page.getByRole("checkbox", { name: "Gifts first" }).uncheck();
  await press("Pin", table);
  await waitForTitles([table, ...without(table)]);
  expect(await ruleSwitch().isChecked()).toBe(true);
  await press("Pin", grinder);
  await press("Hide", espresso);
  await press("Bury", beans);
  const changed = [table, grinder, ...without(table, grinder, espresso, beans), beans];
  await waitForTitles(changed);
  expect(await titlesOf(page)).toHaveLength(changed.length);
  await press("Boost", "Stoneware Mug Set of 4");
  await waitForTitles([table, grinder, "Stoneware Mug Set of 4"]);

  // Filters and other searches operate as before, and each search has its own rule.
  await openFilters();
  await page.getByRole("checkbox", { name: /^Tables/ }).check();
  await page.waitForURL(/filter\.type=Tables/);
  await waitForTitles([table]);
  await page.getByRole("combobox", { name: "Search" }).fill("espresso");
  await page.getByRole("combobox", { name: "Search" }).press("Enter");
  await waitForTitles([espresso]);

  const other = await open();
  await go("/search?q=coffee", other.page);
  await waitForTitles(coffee, other.page);
  await other.context.close();

  await page.goBack();
  await page.goBack();
  await waitForTitles([table, grinder]);
  // A hidden product is not in the list, so the rule itself has the button.
  await press("Undo:", espresso);
  await vi.waitFor(async () => expect(await titlesOf(page)).toContain(espresso), WAIT);
  await page.reload({ waitUntil: "networkidle" });
  await waitForTitles(coffee);
});

it("shows the list without the rule when the rule gets no answer", async () => {
  await go("/search?q=coffee");
  await page.route("**/rule?*", (route) => route.fulfill({ status: 503, body: "{}" }));
  await ruleSwitch().click();
  await page.getByText("The rule does not operate now").waitFor();
  await waitForTitles(coffee);
});

it("accepts only products of the demo in a rule, and no text of a visitor", async () => {
  const send = (body: unknown, path = "/rule?q=coffee") =>
    fetch(url + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.1.1.1" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const correct = { giftsFirst: false, choices: { "oak-coffee-table": "pin" } };
  const answer = await send(correct);
  expect(answer.status).toBe(200);
  const { products } = (await answer.json()) as { products: { title: string }[] };
  expect(products[0]?.title).toBe("Oak Coffee Table");
  for (const wrong of [
    "",
    "null",
    "[]",
    "{",
    {},
    { ...correct, giftsFirst: "yes" },
    { ...correct, choices: { unknown: "pin" } },
    { ...correct, choices: { "oak-coffee-table": "delete" } },
    { ...correct, choices: { "oak-coffee-table": ["pin"] } },
    { ...correct, choices: "pin" },
    { ...correct, choices: { __proto__x: "pin" } },
    { giftsFirst: false, choices: {} },
  ]) {
    expect((await send(wrong)).status, JSON.stringify(wrong)).toBe(400);
  }
  expect((await send("x".repeat(20_000))).status).toBe(413);
  expect((await send(correct, "/rule?q=coffee&page=0")).status).toBe(400);
  expect((await send(correct, "/rule")).status).toBe(400);
});

it("limits the requests of one visitor, and not those of the others", async () => {
  const from = (address: string, path = "/search?q=coffee") =>
    fetch(url + path, { headers: { "x-forwarded-for": address } });
  const many = await Promise.all(Array.from({ length: 80 }, () => from("10.2.2.2")));
  const refused = many.filter(({ status }) => status === 429);
  expect(refused.length).toBeGreaterThan(20);
  expect(Number(refused[0]?.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(many.filter(({ status }) => status === 200).length).toBeGreaterThan(10);
  expect((await from("10.2.2.3")).status).toBe(200);
});

it("is usable on a phone and without a mouse", async () => {
  const phone = await open({ viewport: { width: 360, height: 740 }, hasTouch: true });
  for (const path of ["/", "/search?q=coffee", "/products/linen-shirt"]) {
    await go(path, phone.page);
    const { scroll, client } = await phone.page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(scroll, path).toBeLessThanOrEqual(client);
  }
  await phone.context.close();

  await go("/search?q=coffee");
  await ruleSwitch().focus();
  await page.keyboard.press("Space");
  await waitForTitles(["Stoneware Mug Set of 4"]);
  expect(await ruleSwitch().evaluate((one) => one === document.activeElement)).toBe(true);
});

it("keeps the secret key and the searches of visitors to itself", async () => {
  await go("/search?q=coffee-of-jane");
  const files = (await readdir(join(DEMO, "build/client"), { recursive: true })).filter((name) =>
    /\.\w+$/.test(name),
  );
  expect(files.length).toBeGreaterThan(3);
  for (const file of files) {
    expect(await readFile(join(DEMO, "build/client", file), "utf8"), file).not.toContain(secretKey);
  }
  expect(await page.content()).not.toContain(secretKey);
  expect(log).not.toContain(secretKey);
  expect(log).not.toContain("jane");
  // A search engine must not show an address with the text of a different person.
  expect(await page.locator("meta[name=robots]").getAttribute("content")).toBe("noindex");
});

it("tells that the demo is down, and still leads to the code", async () => {
  await go("/search?q=coffee");
  await primrow.crash();
  await page.getByRole("combobox", { name: "Search" }).fill("tea");
  await page.getByRole("combobox", { name: "Search" }).press("Enter");
  await page.getByRole("heading", { name: "The demo is not available now" }).waitFor();
  await page.getByRole("link", { name: "Code" }).waitFor();
  const answer = await fetch(`${url}/search?q=coffee`);
  expect(answer.status).toBe(503);
  expect(await answer.text()).toContain("The demo is not available now");
  expect((await fetch(url)).status).toBe(200);
});
