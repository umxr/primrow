// UMA-351: a person who does not know Primrow tries a search, changes a rule and sees the result.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startBrowser } from "./browser.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, findPort, type PrimrowServer } from "./primrow-server.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DEMO = join(ROOT, "apps/demo");
const run = promisify(execFile);
/** Not with the package manager, because the copy is not a part of its workspaces. */
const build = (env: NodeJS.ProcessEnv) =>
  run(join(copy, "node_modules/.bin/react-router"), ["build"], { cwd: copy, env });
const WAIT = { timeout: 5000 };
/** UMA-367: the demo is one part of a domain, next to the home page and the documentation. */
const PUBLIC = "https://example.com/demo";

let database: TestDatabase;
let browser: Browser;
let primrow: PrimrowServer;
let demo: ChildProcess;
/** The copy of the demo that this test builds, and the folder around it. */
let copy: string;
let folder: string;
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
    env: { PATH: process.env.PATH, DATABASE_URL: database.url, VITE_DEMO_URL: PUBLIC },
  });
  const settings = Object.fromEntries(stdout.split("\n").map((line) => line.split("=")));
  secretKey = settings.PRIMROW_SECRET_KEY;
  primrow = await createPrimrowServer(database.url, "http://127.0.0.1:1", engine.url);
  await primrow.start();

  // `check.sh` builds the demo at the same time, and two builds in one folder delete the files of each other.
  folder = await mkdtemp(join(tmpdir(), "primrow-demo-"));
  copy = join(folder, "apps/demo");
  await mkdir(join(folder, "apps"));
  const isSource = (path: string) => !/\/(node_modules|build|\.react-router|\.env)$/.test(path);
  await cp(DEMO, copy, { recursive: true, filter: isSource });
  await Promise.all([
    ...["assets", "examples"].map((name) => symlink(join(ROOT, name), join(folder, name))),
    symlink(join(DEMO, "node_modules"), join(copy, "node_modules")),
  ]);

  const port = await findPort();
  url = `http://127.0.0.1:${port}/demo`;
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "production",
    PORT: String(port),
    VITE_PRIMROW_URL: primrow.url,
    VITE_DEMO_URL: PUBLIC,
    TRUSTED_PROXIES: "1",
    ...settings,
  };
  await build(env);
  demo = spawn(process.execPath, ["server.ts"], { cwd: copy, env });
  for (const stream of [demo.stdout, demo.stderr]) {
    stream?.on("data", (chunk) => {
      log += chunk;
    });
  }
  const isReady = async () => {
    const answer = await fetch(`${url}/search`);
    expect(await answer.text(), log).toContain("300 products");
  };
  await vi.waitFor(isReady, { timeout: 60_000, interval: 500 });
  const query = { q: "coffee", country: "GB", locale: "en", key: settings.VITE_PRIMROW_KEY };
  const answer = await fetch(`${primrow.url}/v1/search?${new URLSearchParams(query)}`);
  const { products } = (await answer.json()) as { products: { title: string }[] };
  coffee = products.map(({ title }) => title);
  // All of them must be on the first page, because the tests compare the full list.
  expect(coffee.length).toBeGreaterThan(6);
  expect(coffee.length).toBeLessThan(20);
}, 300_000);
afterAll(async () => {
  if (demo?.exitCode === null) {
    demo.kill("SIGKILL");
    await once(demo, "exit");
  }
  await Promise.all([browser?.close(), primrow?.crash(), database?.stop()]);
  if (folder) await rm(folder, { recursive: true });
});

let context: BrowserContext;
let page: Page;
let errors: string[];
/** Requests that would go to the home page of the domain. */
let outside: string[];
async function open(options: Parameters<Browser["newContext"]>[0] = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const { origin, pathname } = new URL(request.url());
    if (origin === new URL(url).origin && !/^\/demo(\/|$)/.test(pathname)) outside.push(pathname);
  });
  return { context, page };
}
beforeEach(async () => {
  errors = [];
  outside = [];
  ({ context, page } = await open());
});
afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
  expect(outside).toEqual([]);
});

const sendRule = (address: string, body: unknown, path = "/rule?q=coffee") =>
  fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": address },
    body: typeof body === "string" ? body : JSON.stringify(body),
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

it("finds only sofas for a couch, because the first page suggests this search", async () => {
  await go("/search?q=couch");
  const titles = await titlesOf(page);
  expect(titles).toEqual(expect.arrayContaining(["Corner Sofa Bed", "Velvet Sofa 3 Seater"]));
  expect(titles.length).toBeGreaterThan(3);
  expect(titles.filter((title) => !/\bSofa\b/.test(title))).toEqual([]);
});

// X, Slack and LinkedIn read only the first answer of the server, and need the full address.
it("gives a shared link a title, a text and a large picture", async () => {
  for (const path of ["/", "/search?q=coffee", "/products/linen-shirt"]) {
    const html = await (await fetch(url + path)).text();
    const tag = (name: string) =>
      html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]+)"`))?.[1];
    expect(tag("og:title"), path).toContain("Primrow");
    expect(tag("og:description"), path).toContain("open source");
    expect(tag("twitter:card"), path).toBe("summary_large_image");
    // LinkedIn needs the address of the page itself.
    expect(tag("og:url"), path).toBe(PUBLIC + (path === "/" ? "" : path));
    expect(tag("og:image:alt"), path).toContain("Primrow");
    const picture = new URL(tag("og:image") ?? "");
    expect(picture.href, path).toContain(`${PUBLIC}/`);

    const answer = await fetch(new URL(picture.pathname, url));
    expect(answer.headers.get("content-type")).toBe("image/png");
    const file = Buffer.from(await answer.arrayBuffer());
    // The first part of a PNG has its width and its height.
    expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(file.length).toBeLessThan(300_000);
  }
});

it("answers only below its own part of the domain", async () => {
  for (const [path, status] of [
    ["/demo", 200],
    ["/demo/", 200],
    ["/", 404],
    ["/search?q=coffee", 404],
    ["/demonstration", 404],
  ] as const) {
    const answer = await fetch(new URL(path, url), { redirect: "manual" });
    expect(answer.status, path).toBe(status);
  }
});

it("suggests products, filters them and shows one", async () => {
  await go("/");
  await page.getByRole("combobox", { name: "Search" }).fill("linen sh");
  await page.getByRole("option", { name: "Linen Shirt", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Linen Shirt" }).waitFor();
  await page.getByText("£55.00").waitFor();
  await page.getByText("Color: White, Navy, Sage").waitFor();
  const picture = await fetch(`${url}/pictures/linen-shirt.svg`);
  expect(picture.headers.get("content-type")).toBe("image/svg+xml");
  expect(await picture.text()).toContain("👔");

  await go("/search?q=shirt");
  const pictures = page.getByRole("list", { name: "Products" }).locator("img");
  // A browser can wait with a picture until it is near the screen.
  const areShown = () =>
    pictures.evaluateAll((all) =>
      all.map((one) => {
        const isShown = (one as HTMLImageElement).naturalWidth > 0;
        if (!isShown) one.scrollIntoView();
        return isShown;
      }),
    );
  await vi.waitFor(async () => expect(new Set(await areShown())).toEqual(new Set([true])), WAIT);
  await openFilters();
  await page.getByRole("checkbox", { name: /^Shirts/ }).check();
  await page.waitForURL(/filter\.type=Shirts/);
  await vi.waitFor(async () => {
    const titles = await titlesOf(page);
    expect(titles.length).toBeGreaterThan(3);
    expect(titles.filter((title) => !/ Shirt$/.test(title))).toEqual([]);
  }, WAIT);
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
  // The rule itself is gone too, and not only its result.
  expect(await ruleSwitch().isChecked()).toBe(false);
  expect(await page.getByRole("button", { name: /^Undo/ }).count()).toBe(0);
});

it("changes only what the visitor asks for", async () => {
  await go("/search?q=coffee");
  const espresso = "Espresso Machine";
  const pin = page.getByRole("button", { name: `Pin ${espresso}`, exact: true });
  await pin.click();
  await waitForTitles([espresso, ...without(espresso)]);
  expect(await pin.getAttribute("aria-pressed")).toBe("true");
  // Capital letters make no difference for a rule.
  await page.getByRole("combobox", { name: "Search" }).fill("COFFEE");
  await page.getByRole("combobox", { name: "Search" }).press("Enter");
  await page.getByRole("heading", { level: 1, name: "COFFEE" }).waitFor();
  await waitForTitles([espresso, ...without(espresso)]);

  await press("Undo:", espresso);
  await waitForTitles(coffee);
  expect(await pin.getAttribute("aria-pressed")).toBe("false");
  expect(await ruleSwitch().isChecked()).toBe(false);
});

it("tells the truth while the rule is on its way, and in an order by price", async () => {
  await go("/search?q=coffee");
  const isFree = Promise.withResolvers<void>();
  await page.route("**/rule?*", async (route) => {
    await isFree.promise;
    await route.continue();
  });
  await ruleSwitch().click();
  const list = page.getByRole("list", { name: "Products" });
  await vi.waitFor(async () => expect(await list.getAttribute("aria-busy")).toBe("true"), WAIT);
  expect(await page.getByText("This rule changes nothing").count()).toBe(0);
  isFree.resolve();
  await waitForTitles(["Stoneware Mug Set of 4"]);
  expect(await list.getAttribute("aria-busy")).toBe("false");

  await go("/search?q=coffee&sort=price_asc");
  const [first, second] = await titlesOf(page);
  await press("Pin", second ?? "");
  await page.getByText("In an order by price, a rule can only hide products").waitFor();
  await waitForTitles([first ?? ""]);
});

it("shows that a slow search is on its way, also from an error page", async () => {
  // In CI, this failed two times with the opacity 1. A slow computer can make no new pictures of the page
  // for some seconds, and a transition then does not continue. So this goes to its end itself.
  const main = page.getByRole("main");
  let longestMs = 0;
  const look = async () => {
    const { transitions, ...now } = await main.evaluate((one) => {
      const start = getComputedStyle(one).opacity;
      const transitions = one.getAnimations().map((transition) => {
        const { currentTime, effect } = transition;
        const endTime = Number(effect?.getComputedTiming().endTime);
        transition.finish();
        return { currentTime, endTime };
      });
      // A file that did not arrive also has a place in this list, but no rules.
      const rules = [...document.styleSheets].map((file) => {
        try {
          return file.cssRules.length;
        } catch {
          return 0;
        }
      });
      return {
        isBusy: one.getAttribute("aria-busy"),
        opacity: getComputedStyle(one).opacity,
        transitions,
        facts: { start, rules, visible: document.visibilityState },
      };
    });
    longestMs = Math.max(longestMs, ...transitions.map(({ endTime }) => endTime));
    // One line, because Vitest shows only the lines next to a difference.
    return { ...now, facts: JSON.stringify({ ...now.facts, transitions }) };
  };
  const state = (isBusy: string, opacity: string) => ({
    isBusy,
    opacity,
    facts: expect.any(String),
  });
  for (const path of ["/search?q=coffee", "/unknown"]) {
    await go(path);
    expect(await look(), path).toEqual(state("false", "1"));
    const isFree = Promise.withResolvers<void>();
    await page.route("**/v1/search?*", async (route) => {
      await isFree.promise;
      await route.continue();
    });
    await page.getByRole("combobox", { name: "Search" }).fill("couch");
    await page.getByRole("combobox", { name: "Search" }).press("Enter");
    await vi.waitFor(async () => expect(await look(), path).toEqual(state("true", "0.5")), WAIT);
    // A shopper must see the change soon.
    expect(longestMs, path).toBeLessThanOrEqual(500);
    isFree.resolve();
    await vi.waitFor(async () => expect(await titlesOf(page)).toContain("Corner Sofa Bed"), WAIT);
    await vi.waitFor(async () => expect(await look(), path).toEqual(state("false", "1")), WAIT);
    await page.unroute("**/v1/search?*");
  }
});

it("keeps the keyboard in its place when a product or a button goes away", async () => {
  await go("/search?q=coffee");
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  await page.getByRole("button", { name: "Hide Espresso Machine", exact: true }).press("Enter");
  await waitForTitles(without("Espresso Machine"));
  await vi.waitFor(async () => expect(await focused()).toBe("You are the merchant"), WAIT);
  await page.getByRole("button", { name: "Undo: Espresso Machine", exact: true }).press("Enter");
  await waitForTitles(coffee);
  await vi.waitFor(async () => expect(await focused()).toBe("You are the merchant"), WAIT);
});

it("shows the list without the rule when the rule gets no answer", async () => {
  await go("/search?q=coffee");
  await page.route("**/rule?*", (route) => route.fulfill({ status: 503, body: "{}" }));
  await ruleSwitch().click();
  await page.getByText("The rule does not operate now").waitFor();
  await waitForTitles(coffee);
});

it("accepts only products of the demo in a rule, and no text of a visitor", async () => {
  const send = (body: unknown, path?: string) => sendRule("10.1.1.1", body, path);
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
    { giftsFirst: true, choices: { "oak-coffee-table": "delete" } },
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
  const logBefore = log;
  const refused = await fetch(`${url}/rule?q=coffee`);
  expect(refused.status).toBe(405);
  expect(refused.headers.get("allow")).toBe("POST");
  expect(log).toBe(logBefore);
});

it("uses the filters, the order and the synonyms of the shop with a rule", async () => {
  const titlesWith = async (address: string, choices: object) => {
    const answer = await sendRule("10.1.1.2", { giftsFirst: false, choices }, `/rule?${address}`);
    expect(answer.status, address).toBe(200);
    const { products } = (await answer.json()) as { products: { title: string }[] };
    return products.map(({ title }) => title);
  };
  const tables = "q=coffee&filter.type=Tables";
  const found = await titlesWith(tables, { "oak-coffee-table": "pin" });
  expect(found[0]).toBe("Oak Coffee Table");
  expect(found.filter((title) => !title.endsWith("Coffee Table"))).toEqual([]);
  const cheapFirst = await titlesWith("q=coffee&sort=price_asc", { "espresso-machine": "hide" });
  expect(cheapFirst[0]).toBe("Coffee Beans Dark Roast 1 kg");
  expect(cheapFirst.at(-1)).toMatch(/Coffee Table$/);
  expect(cheapFirst).not.toContain("Espresso Machine");
  const couches = await titlesWith("q=couch", { "corner-sofa-bed": "pin" });
  expect(couches).toContain("Velvet Sofa 3 Seater");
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

  const rule = { giftsFirst: true, choices: {} };
  const rules = await Promise.all(Array.from({ length: 60 }, () => sendRule("10.2.2.4", rule)));
  expect(rules.filter(({ status }) => status === 429).length).toBeGreaterThan(20);
  // The system does not accept 400 new connections at the same time.
  const pictures: Response[] = [];
  for (let count = 0; count < 400; count += 50) {
    const some = Array.from({ length: 50 }, () => from("10.2.2.5", "/pictures/linen-shirt.svg"));
    pictures.push(...(await Promise.all(some)));
  }
  expect(pictures.filter(({ status }) => status === 429).length).toBeGreaterThan(50);
  // All visitors share the 100 requests each second of the one secret key, so a visitor who does
  // not stop must get only a small part of them.
  await Promise.all(Array.from({ length: 80 }, () => from("10.2.2.6")));
  let accepted = 0;
  const end = performance.now() + 2000;
  while (performance.now() < end) {
    if ((await from("10.2.2.6")).status === 200) accepted++;
    await sleep(25);
  }
  expect(accepted).toBeGreaterThan(0);
  expect(accepted).toBeLessThanOrEqual(6);
});

it("does not start with wrong settings", async () => {
  const correct = {
    ...{ PATH: process.env.PATH, PORT: "1", TRUSTED_PROXIES: "1" },
    ...{ VITE_PRIMROW_URL: primrow.url, VITE_PRIMROW_KEY: "pk_1", PRIMROW_SECRET_KEY: "sk_1" },
    VITE_DEMO_URL: PUBLIC,
  };
  for (const [name, value] of [
    ["TRUSTED_PROXIES", "yes"],
    ["TRUSTED_PROXIES", "-1"],
    ["TRUSTED_PROXIES", "1.5"],
    ["VITE_PRIMROW_URL", "primrow"],
    ["VITE_PRIMROW_URL", "search.example.com:443"],
    ["VITE_PRIMROW_KEY", ""],
    ["PRIMROW_SECRET_KEY", ""],
    // The pages show the public key to all people, so the two keys must not be in the wrong place.
    ["VITE_PRIMROW_KEY", "sk_1"],
    ["PRIMROW_SECRET_KEY", "pk_1"],
    // The pages have the path of the build, so a different path gives pages without pictures.
    ["VITE_DEMO_URL", ""],
    ["VITE_DEMO_URL", "https://example.com/shop"],
  ] as const) {
    const env = { ...correct, [name]: value };
    const start = run(process.execPath, ["server.ts"], { cwd: copy, env, timeout: 10_000 });
    await expect(start, `${name}=${value}`).rejects.toThrow(name);
  }
  const env = { ...correct, VITE_PRIMROW_URL: "localhost:3000" };
  const start = run(process.execPath, ["server.ts"], { cwd: copy, env, timeout: 10_000 });
  await expect(start).rejects.toThrow("https://");
  // The build writes this value into the files for the browser.
  for (const VITE_PRIMROW_KEY of ["sk_1", " sk_1"]) {
    const wrong = { ...correct, HOME: process.env.HOME, VITE_PRIMROW_KEY };
    await expect(build(wrong), VITE_PRIMROW_KEY).rejects.toThrow("VITE_PRIMROW_KEY");
  }
  // Each page uses this address, so a wrong one gives only error pages.
  for (const VITE_DEMO_URL of ["demo.example.com", "localhost:3001"]) {
    const wrong = { PATH: process.env.PATH, HOME: process.env.HOME, VITE_DEMO_URL };
    await expect(build(wrong), VITE_DEMO_URL).rejects.toThrow("VITE_DEMO_URL");
  }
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

it("has the fonts of Primrow, and asks no other company for them", async () => {
  const hosts = new Set<string>();
  // This failed two times in CI, and the list of fonts was empty. So a failure must also tell the cause.
  const problems: string[] = [];
  page.on("request", (request) => hosts.add(new URL(request.url()).origin));
  page.on("requestfailed", (request) => {
    problems.push(`${request.url()} ${request.failure()?.errorText}`);
  });
  page.on("response", (response) => {
    if (!response.ok()) problems.push(`${response.url()} ${response.status()}`);
  });
  await go("/search?q=coffee");
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].map(
      ({ family, status }) => `${family.replaceAll('"', "")} ${status}`,
    );
  });
  expect({ fonts: fonts.toSorted(), problems }).toEqual({
    fonts: ["Funnel Display loaded", "Funnel Sans loaded"],
    problems: [],
  });
  expect([...hosts]).toEqual([new URL(url).origin]);
});

it("has text that is easy to read on each colour, in the light and in the dark", async () => {
  for (const colorScheme of ["light", "dark"] as const) {
    const { page, context } = await open({ colorScheme });
    await go("/search?q=coffee", page);
    await page.getByRole("button", { name: `Pin ${coffee.at(-1)}`, exact: true }).click();
    const marks = page.getByRole("list", { name: "Products" }).getByText("Pinned", { exact: true });
    await marks.first().waitFor();
    const pressed = page.locator(".actions [aria-pressed=true]").first();
    const search = page.getByRole("button", { name: "Search" });
    for (const [name, one] of Object.entries({ mark: marks.first(), pressed, search })) {
      const contrast = await one.evaluate((element) => {
        const light = (color: string) => {
          const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map((part) => {
            const value = Number(part) / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
        };
        const { color, backgroundColor } = getComputedStyle(element);
        const [low = 1, high = 0] = [light(color), light(backgroundColor)].toSorted(
          (a, b) => a - b,
        );
        return high / low;
      });
      expect(contrast, `${name}, ${colorScheme}`).toBeGreaterThanOrEqual(4.5);
    }
    await context.close();
  }
});

it("keeps the secret key and the searches of visitors to itself", async () => {
  await go("/search?q=coffee-of-jane");
  const files = (await readdir(join(copy, "build/client"), { recursive: true })).filter((name) =>
    /\.\w+$/.test(name),
  );
  expect(files.length).toBeGreaterThan(3);
  for (const file of files) {
    expect(await readFile(join(copy, "build/client", file), "utf8"), file).not.toContain(secretKey);
  }
  expect(await page.content()).not.toContain(secretKey);
  expect(log).not.toContain(secretKey);
  const rule = { giftsFirst: true, choices: {} };
  const answer = await sendRule("10.4.4.4", rule, "/rule?q=coffee-of-jane");
  expect(answer.status).toBe(200);
  expect(await answer.text()).not.toContain(secretKey);
  for (const path of ["/%jane", "/pictures/%jane", "/jane?q=jane", "/search?q=%jane"]) {
    await fetch(url + path);
  }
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
