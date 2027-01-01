// UMA-313: a developer copies an example storefront that finds its products with the public SDK.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request as sendRequest } from "node:http";
import type { AddressInfo } from "node:net";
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
import { installShop, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";
import { startStorefrontApi } from "./storefront-api.ts";

const EXAMPLE = fileURLToPath(new URL("../../examples/hydrogen", import.meta.url));
const DOMAIN = "hydrogen.myshopify.com";
const WAIT = { timeout: 5000 };
/** Shoppers get a change in less than 10 seconds. */
const IN_TIME = { timeout: 15_000 };
const product = (id: number, title: string, value: string, price: number, warmth = 0) => ({
  id,
  title,
  option: { name: "Color" },
  variants: [{ value, price }],
  metafields: { "custom.warmth": { value: String(warmth) } },
});
const SOCKS = Array.from({ length: 30 }, (_, i) => product(100 + i, `Sock ${i}`, "Grey", 5));
const STORE: TestStore = {
  locales: [
    { locale: "en", published: true },
    { locale: "fr", published: true },
  ],
  markets: [
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["FR"], currency: "EUR", rate: 2 },
  ],
  definitions: [{ key: "custom.warmth", type: "number_integer", isPublic: true }],
  products: [
    product(1, "Linen shirt", "Red", 1234.5, -5),
    product(2, "Linen shirt & tie", "Blue", 30, -2),
    product(3, "Wool scarf", "Red", 20),
    ...SOCKS,
  ],
  collections: [
    { id: 1, title: "Summer", productIds: [1, 2, 3] },
    { id: 2, title: "Socks", productIds: SOCKS.map(({ id }) => id) },
  ],
};

let database: TestDatabase;
let shopify: FalseShopify;
let storefrontApi: Awaited<ReturnType<typeof startStorefrontApi>>;
let browser: Browser;
let server: PrimrowServer;
let shop: Shop;
let folder: string;
let example: ChildProcess;
let proxy: Awaited<ReturnType<typeof startProxy>>;
let url: string;
let log = "";

/** A proxy between the shop and Primrow, as in production. It can also fail. */
async function startProxy(target: string) {
  const state = {
    mode: "operates" as "operates" | "down" | "hangs" | "refuses",
    /** The headers "authorization" of the requests. Only a server sends one. */
    keys: new Set<string>(),
  };
  const server = createServer((request, response) => {
    const { mode, keys } = state;
    if (mode === "down") return void request.socket.destroy();
    if (mode === "hangs") return void response.writeHead(200).write("{");
    if (mode === "refuses") return void response.writeHead(400).end("<h1>Bad request</h1>");
    keys.add(request.headers.authorization ?? "");
    const { method, headers } = request;
    const passed = sendRequest(target + request.url, { method, headers }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    passed.on("error", () => response.destroy());
    request.pipe(passed);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return Object.assign(state, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  });
}

beforeAll(async () => {
  browser = await startBrowser();
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  [shopify, storefrontApi] = await Promise.all([startFalseShopify(), startStorefrontApi(STORE)]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  shop = await installShop(server, shopify, DOMAIN, STORE);

  // A copy without the rest of the repository proves that the example needs no other file of it.
  folder = await mkdtemp(join(tmpdir(), "primrow-hydrogen-"));
  const isSource = (path: string) => !/\/(node_modules|build|\.react-router|\.env)$/.test(path);
  await cp(EXAMPLE, folder, { recursive: true, filter: isSource });
  await symlink(join(EXAMPLE, "node_modules"), join(folder, "node_modules"));
  // The README says that a developer changes only these two values.
  const market = join(folder, "app/market.ts");
  const own = (await readFile(market, "utf8")).replace('"GB"', '"FR"').replace('"en"', '"fr"');
  await writeFile(market, own);
  proxy = await startProxy(server.url);
  const port = await findPort();
  url = `http://127.0.0.1:${port}`;
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    VITE_PRIMROW_URL: proxy.url,
    VITE_PRIMROW_KEY: shop.publicKey,
    PRIMROW_SECRET_KEY: shop.secretKey,
    PUBLIC_STORE_DOMAIN: DOMAIN,
    FAKE_SHOPIFY_URL: storefrontApi.url,
  };
  // Not with the package manager, because the copy is not a part of its workspaces.
  const program = join(folder, "node_modules/.bin/react-router");
  await promisify(execFile)(program, ["build"], { cwd: folder, env });
  const fake = fileURLToPath(new URL("./shopify-fake.ts", import.meta.url));
  const main = join(folder, "node_modules/@react-router/serve/bin.cjs");
  example = spawn(process.execPath, ["--import", fake, main, "build/server/index.js"], {
    cwd: folder,
    env,
  });
  for (const stream of [example.stdout, example.stderr]) {
    stream?.on("data", (chunk) => {
      log += chunk;
    });
  }
  await vi.waitFor(async () => expect((await fetch(url)).status, log).toBe(200), IN_TIME);
}, 300_000);
afterAll(async () => {
  if (example?.exitCode === null) {
    example.kill("SIGKILL");
    await once(example, "exit");
  }
  await Promise.all([browser?.close(), proxy?.close(), server?.crash()]);
  await Promise.all([shopify?.close(), storefrontApi?.close(), database?.stop()]);
  if (folder) await rm(folder, { recursive: true });
});

let context: BrowserContext;
let page: Page;
let errors: string[];
/** The addresses that the browser asked for data. */
let requests: string[];
async function open(options: { javaScriptEnabled?: boolean } = {}) {
  context = await browser.newContext(options);
  page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.resourceType() === "fetch") requests.push(request.url());
  });
}
beforeEach(async () => {
  [errors, requests] = [[], []];
  await open();
});
afterEach(async () => {
  proxy.mode = "operates";
  await context.close();
  expect(errors).toEqual([]);
});

const go = (path: string) => page.goto(url + path, { waitUntil: "networkidle" });
const heading = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });
const searchBox = () => page.getByRole("combobox", { name: "Search" });
const titles = () =>
  page.getByRole("list", { name: "Products" }).getByRole("heading").allTextContents();
const waitForTitles = (...expected: string[]) =>
  vi.waitFor(async () => expect(await titles()).toEqual(expected), WAIT);
/** A price of the French market, in the French format. Its spaces are not usual ones. */
const price = (amount: string) => page.getByText(new RegExp(`^${amount.replace(" ", "\\s")}\\s€$`));
const suggestions = () => page.getByRole("listbox").getByRole("option");
const waitForSuggestions = (...expected: string[]) =>
  vi.waitFor(async () => expect(await suggestions().allTextContents()).toEqual(expected), WAIT);
/** The browser then asked Primrow itself, and not the server of the storefront. */
const expectDirectRequests = () => {
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.filter((address) => !address.startsWith(`${proxy.url}/v1/`))).toEqual([]);
};

it("has an index and the filters of the store", { timeout: 60_000 }, async () => {
  const collection = `collections/${encodeURIComponent(gid("Collection", 2))}/products`;
  const totals = async () =>
    Promise.all(
      ["search", collection].map(
        async (path) => ((await (await shop.search(path)).json()) as Results).total,
      ),
    );
  await expect.poll(totals, { timeout: 30_000 }).toEqual([33, 30]);
  const filters = [{ name: "option.Color" }, { name: "price" }, { name: "number.custom.warmth" }];
  const rules = [{ name: "Summer", collections: [gid("Collection", 1)], pin: [gid("Product", 3)] }];
  const redirects = [{ queries: ["delivery"], url: "/collections/collection-2" }];
  const draft = await shop.send("PUT", "rules/draft", { rules, redirects, filters });
  const { version } = (await draft.json()) as { version: number };
  expect((await shop.send("POST", "rules/publish", { version })).status).toBe(200);
  const filterNames = async () =>
    (await shop.get("search", { count: "store" })).filters?.map(({ filter }) => filter);
  await expect
    .poll(filterNames, IN_TIME)
    .toEqual(["filter.option.Color", "filter.price", "filter.number.custom.warmth"]);
  const first = async () => (await shop.get(collectionPath(1))).products[0]?.id;
  await expect.poll(first, IN_TIME).toBe(gid("Product", 3));
});
const collectionPath = (id: number) =>
  `collections/${encodeURIComponent(gid("Collection", id))}/products`;

it("searches from each page, also without JavaScript", async () => {
  await context.close();
  await open({ javaScriptEnabled: false });
  await go("/");
  await searchBox().fill("linen");
  await searchBox().press("Enter");
  await page.waitForURL(/\/search\?q=linen$/);
  await waitForTitles("Linen shirt", "Linen shirt & tie");
  await price("2 469,00").waitFor();

  await page.getByRole("checkbox", { name: /^Blue/ }).check();
  await page.getByRole("button", { name: "Apply" }).click();
  await waitForTitles("Linen shirt & tie");
  await page.getByText("1 product", { exact: true }).waitFor();
  expect(await searchBox().inputValue()).toBe("linen");
});

it("shows a collection in the order of the merchant", async () => {
  await go("/");
  await page.getByRole("link", { name: "Summer" }).click();
  await heading("Summer").waitFor();
  await waitForTitles("Wool scarf", "Linen shirt", "Linen shirt & tie");
  await page.getByRole("combobox", { name: "Sort" }).selectOption({ label: "Price: low to high" });
  await waitForTitles("Wool scarf", "Linen shirt & tie", "Linen shirt");
  expect((await fetch(`${url}/collections/unknown`)).status).toBe(404);
});

it("filters in the browser, and keeps the filters in the address", async () => {
  await go("/search?q=linen&utm_source=mail");
  requests = [];
  await page.getByRole("checkbox", { name: "Red (1)" }).check();
  await waitForTitles("Linen shirt");
  // The shopper sees that a second value gives more products.
  await page.getByRole("checkbox", { name: "Blue (1)" }).check();
  await waitForTitles("Linen shirt", "Linen shirt & tie");
  await page.getByRole("spinbutton", { name: "Highest price" }).fill("100");
  await page.getByRole("spinbutton", { name: "Highest price" }).press("Enter");
  await waitForTitles("Linen shirt & tie");
  expectDirectRequests();

  const { searchParams } = new URL(page.url());
  expect(searchParams.getAll("filter.option.Color").toSorted()).toEqual(["Blue", "Red"]);
  await page.reload();
  await waitForTitles("Linen shirt & tie");
  expect(await page.getByRole("checkbox", { name: /^Red/ }).isChecked()).toBe(true);
  await page.goBack();
  await waitForTitles("Linen shirt", "Linen shirt & tie");
  expect(await page.getByRole("spinbutton", { name: "Highest price" }).inputValue()).toBe("");
  await page.goBack();
  await waitForTitles("Linen shirt");
  expect(await page.getByRole("checkbox", { name: /^Blue/ }).isChecked()).toBe(false);
  // The page shows a filter also when it leaves no product with a price.
  await go("/search?q=linen&filter.price.max=1");
  await page.getByText("No products found").waitFor();
  expect(await page.getByRole("spinbutton", { name: "Highest price" }).inputValue()).toBe("1");
});

const slowDown = (path: string) =>
  page.route(`${proxy.url}/v1/${path}*`, async (route) => {
    await sleep(500);
    // The browser stops the request of an earlier click.
    await route.continue().catch(() => {});
  });

it("keeps a second click while the results of the first one are on their way", async () => {
  await go("/search?q=linen");
  await slowDown("search");
  await page.getByRole("checkbox", { name: /^Red/ }).click();
  await page.getByRole("checkbox", { name: /^Blue/ }).click();
  await page.waitForURL(/Color=\w+&filter\.option\.Color=/);
  await waitForTitles("Linen shirt", "Linen shirt & tie");
});

it("never removes what the shopper writes", async () => {
  // Before the scripts of the page operate.
  await page.route("**/*.js", async (route) => {
    await sleep(500);
    await route.continue();
  });
  await page.goto(`${url}/search?q=linen`, { waitUntil: "commit" });
  await searchBox().fill("wool");
  await page.getByRole("checkbox", { name: /^Red/ }).check();
  await page.waitForLoadState("networkidle");
  await waitForTitles("Linen shirt");
  expect(await searchBox().inputValue()).toBe("wool");
  expect(await page.getByRole("checkbox", { name: /^Red/ }).isChecked()).toBe(true);

  // While results are on their way.
  await slowDown("search");
  await page.getByRole("checkbox", { name: /^Blue/ }).check();
  await page.getByRole("spinbutton", { name: "Highest price" }).fill("100");
  await searchBox().fill("wool sc");
  await page.waitForURL(/Color=\w+&filter\.option\.Color=/);
  await sleep(200);
  expect(await searchBox().inputValue()).toBe("wool sc");
  expect(await page.getByRole("spinbutton", { name: "Highest price" }).inputValue()).toBe("100");

  // The page of a different search shows its own text and filters.
  await searchBox().press("Enter");
  await waitForTitles("Wool scarf");
  expect(await page.getByRole("checkbox", { checked: true }).count()).toBe(0);
  await page.goBack();
  await waitForTitles("Linen shirt", "Linen shirt & tie");
  expect(await searchBox().inputValue()).toBe("linen");
});

it("never shows the products of a search with the text and the filters of another one", async () => {
  await go("/search?q=linen&filter.option.Color=Red");
  await waitForTitles("Linen shirt");
  /** The fields at the first change of the page that shows the product. A later look can miss a fault. */
  const fieldsWith = (title: string) =>
    page.evaluate(
      (title) =>
        new Promise((resolve) => {
          new MutationObserver((_, observer) => {
            if (document.querySelector(".products h2")?.textContent !== title) return;
            observer.disconnect();
            resolve({
              text: document.querySelector<HTMLInputElement>("[role=combobox][name=q]")?.value,
              filters: document.querySelectorAll(".filters :checked[type=checkbox]").length,
            });
          }).observe(document.body, { childList: true, subtree: true, characterData: true });
        }),
      title,
    );
  const search = fieldsWith("Wool scarf");
  await searchBox().fill("wool sc");
  await searchBox().press("Enter");
  expect(await search).toEqual({ text: "wool sc", filters: 0 });

  const back = fieldsWith("Linen shirt");
  await page.goBack();
  expect(await back).toEqual({ text: "linen", filters: 1 });
});

it("shows the filters of the products also after a search that stops a click", async () => {
  await go("/search?q=linen");
  await slowDown("search");
  await page.getByRole("checkbox", { name: /^Red/ }).click();
  await searchBox().press("Enter");
  await vi.waitFor(
    async () => expect(await page.getByRole("checkbox", { checked: true }).count()).toBe(0),
    WAIT,
  );
  await waitForTitles("Linen shirt", "Linen shirt & tie");
});

it("does not send a price that Primrow refuses", async () => {
  await go("/search?q=linen");
  requests = [];
  await page.getByRole("spinbutton", { name: "Lowest price" }).fill("1e2");
  await page.getByRole("spinbutton", { name: "Highest price" }).fill("50");
  await page.getByRole("spinbutton", { name: "Highest price" }).press("Enter");
  await page.getByRole("checkbox", { name: /^Red/ }).click();
  await sleep(300);
  expect(requests).toEqual([]);
  // The shopper corrects the first field, and the click also counts.
  await page.getByRole("spinbutton", { name: "Lowest price" }).fill("");
  await page.getByRole("spinbutton", { name: "Highest price" }).fill("3e3");
  await page.getByRole("spinbutton", { name: "Highest price" }).press("Enter");
  await waitForTitles("Linen shirt");
  expect(new URL(page.url()).searchParams.get("filter.price.max")).toBe("3000");
});

it("tells the currency of a price, and its usual decimals", async () => {
  await go("/search?q=linen");
  const field = (name: string) => page.getByRole("spinbutton", { name, exact: true });
  expect(await field("Lowest price (€)").getAttribute("placeholder")).toBe("60.00");
  expect(await field("Highest price (€)").getAttribute("placeholder")).toBe("2469.00");
  expect(await field("Lowest warmth").getAttribute("placeholder")).toBe("-5");
  // The browser is in English, and the shop in French. The shopper can write the hint in both.
  await field("Highest price (€)").focus();
  await page.keyboard.type("60.00");
  await page.keyboard.press("Enter");
  await waitForTitles("Linen shirt & tie");
  expect(new URL(page.url()).searchParams.get("filter.price.max")).toBe("60");
  // No product tells the currency now.
  await field("Highest price (€)").fill("1");
  await field("Highest price (€)").press("Enter");
  await page.getByText("No products found").waitFor();
  expect(await field("Highest price (€)").inputValue()).toBe("1");
});

it("filters by a negative number that is not a price", async () => {
  await go("/search?q=linen");
  await page.getByRole("spinbutton", { name: "Highest warmth" }).fill("-3");
  await page.getByRole("spinbutton", { name: "Highest warmth" }).press("Enter");
  await waitForTitles("Linen shirt");
  await page.getByRole("spinbutton", { name: "Lowest warmth" }).fill("-9");
  await page.getByRole("spinbutton", { name: "Highest warmth" }).fill("");
  await page.getByRole("checkbox", { name: /^Red/ }).click();
  await page.waitForURL(/filter\.option\.Color=Red.*warmth\.min=-9/);
  await waitForTitles("Linen shirt");
});

it("shows no title for a filter without values", async () => {
  await page.goto(`${url}/search?q=linen`);
  await page.getByRole("group", { name: "Color" }).waitFor();
  await page.goto(`${url}/search?q=linen&filter.price.min=5000`);
  await page.getByRole("status").getByText("No products found").waitFor();
  // The shopper can still change the price.
  await page.getByRole("group", { name: "Price" }).waitFor();
  expect(await page.getByRole("group", { name: "Color" }).count()).toBe(0);
});

it("has more than one page of products", async () => {
  await go("/collections/collection-2");
  const first = await titles();
  expect(first).toHaveLength(24);
  await page.getByRole("link", { name: "Next page" }).click();
  await vi.waitFor(async () => expect(await titles()).toHaveLength(6), WAIT);
  expect(new Set([...first, ...(await titles())]).size).toBe(30);
  await page.getByRole("link", { name: "Previous page" }).click();
  await waitForTitles(...first);
  // A filter starts again at the first page.
  await go("/collections/collection-2?page=2");
  await page.getByRole("checkbox", { name: /^Grey/ }).check();
  await waitForTitles(...first);
});

it("suggests products while the shopper writes", async () => {
  await go("/");
  requests = [];
  await searchBox().pressSequentially("linen s", { delay: 30 });
  await waitForSuggestions("Linen shirt", "Linen shirt & tie");
  expectDirectRequests();
  await searchBox().press("ArrowDown");
  await searchBox().press("ArrowDown");
  await searchBox().press("Enter");
  await heading("Linen shirt & tie").waitFor();
  // The page of the product comes from Shopify, in the market of the shopper.
  await price("60,00").waitFor();
  expect([...storefrontApi.languages]).toEqual(["FR"]);
  expect(await suggestions().count()).toBe(0);

  await searchBox().fill("wool");
  await waitForSuggestions("Wool scarf");
  await searchBox().press("Escape");
  expect(await suggestions().count()).toBe(0);
  // Chrome alone would also remove the text.
  expect(await searchBox().inputValue()).toBe("wool");
  // The answer for an older text arrives last.
  await page.route(/autocomplete.*q=linen(&|$)/, async (route) => {
    await sleep(700);
    await route.continue().catch(() => {});
  });
  await searchBox().fill("linen");
  await searchBox().fill("wool");
  await waitForSuggestions("Wool scarf");
  await sleep(900);
  await waitForSuggestions("Wool scarf");
  await page.getByRole("heading", { level: 1 }).click();
  expect(await suggestions().count()).toBe(0);
});

it("tells the shopper about other results, and goes to the page of the merchant", async () => {
  await go("/search?q=linen+umbrella");
  await page.getByText("No product has all these words").waitFor();
  await waitForTitles("Linen shirt", "Linen shirt & tie");
  await go("/search?q=xyzzy");
  await page.getByText("No products found").waitFor();

  await searchBox().fill("delivery");
  await searchBox().press("Enter");
  await heading("Socks").waitFor();
  await go("/search?q=delivery");
  await heading("Socks").waitFor();
});

it("uses only the public SDK, and keeps the secret key on the server", async () => {
  const { dependencies, devDependencies } = JSON.parse(
    await readFile(join(EXAMPLE, "package.json"), "utf8"),
  );
  const own = Object.keys({ ...dependencies, ...devDependencies }).filter((name) =>
    name.startsWith("@primrow/"),
  );
  expect(own).toEqual(["@primrow/sdk"]);

  const files = await readdir(join(folder, "build"), { recursive: true, withFileTypes: true });
  for (const file of files.filter((file) => file.isFile())) {
    expect(await readFile(join(file.parentPath, file.name), "utf8")).not.toContain(shop.secretKey);
  }
  for (const path of ["search", "collections/collection-1"]) {
    // The page, and its data for the browser.
    for (const address of [path, `${path}.data`]) {
      const text = await (await fetch(`${url}/${address}`)).text();
      expect(text, address).toContain("Linen shirt");
      expect(text, address).not.toContain(shop.secretKey);
    }
  }
  // The browser sends its key in the address, and only the server sends the secret one.
  expect([...proxy.keys].toSorted()).toEqual(["", `Bearer ${shop.secretKey}`]);
});

it("shows products for a wrong address, and does not write its text into the log", async () => {
  const before = log.length;
  // The message of Primrow contains the name of the filter.
  await go("/search?filter.anna%40example.com=1");
  expect(await titles()).toHaveLength(24);
  const lines = log
    .slice(before)
    .split("\n")
    .filter((line) => line.startsWith("Primrow:"));
  expect(lines).toEqual(["Primrow: status 400"]);
});

it.each(["down", "hangs", "refuses"] as const)(
  "continues to sell with the products of Shopify when Primrow %s",
  async (mode) => {
    await go("/search?q=linen&filter.option.Color=Blue");
    await waitForTitles("Linen shirt & tie");
    proxy.mode = mode;
    await page.getByRole("checkbox", { name: /^Red/ }).click();
    await waitForTitles("Linen shirt", "Linen shirt & tie");
    // The page does not show filters that have no effect.
    await page.getByText("The filters and the order do not operate now").waitFor();
    expect(await page.getByRole("checkbox").count()).toBe(0);
    await price("2 469,00").waitFor();
    await page.getByRole("link", { name: "Linen shirt", exact: true }).click();
    await heading("Linen shirt").waitFor();

    // For a new visitor too, and without a text.
    await go("/collections/collection-1");
    await waitForTitles("Linen shirt", "Linen shirt & tie", "Wool scarf");
    await go("/search?q=");
    expect(await titles()).toHaveLength(24);
    expect(log).not.toContain(shop.secretKey);
  },
);
