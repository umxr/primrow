// The app with an invented shop. The scripts in this folder make their pictures of it. It needs Docker
// and Chrome.
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, BrowserContextOptions, Page } from "playwright-core";
import { pictures, products } from "../../apps/demo/catalogue.ts";
import { buildPages, openInShopify, startBrowser } from "../acceptance/browser.ts";
import { startOpenSearch } from "../acceptance/opensearch.ts";
import { startPostgres, type TestDatabase } from "../acceptance/postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "../acceptance/primrow-server.ts";
import { installShop, type Shop } from "../acceptance/shop.ts";
import { startFalseShopify } from "../acceptance/shopify-server.ts";
import { gid, type TestCollection } from "../acceptance/shopify-store.ts";

const SHOP = "example-shop.myshopify.com";

export interface App {
  browser: Browser;
  database: TestDatabase;
  server: PrimrowServer;
  shop: Shop;
  /** The app in a false Shopify admin. */
  page: Page;
}
interface Options {
  /** The app waits for the products of the first one. */
  collections: [TestCollection, ...TestCollection[]];
  /** The size of the page. */
  view: Pick<BrowserContextOptions, "viewport" | "deviceScaleFactor">;
}

/** The number of a product in the shop. */
export const numberOf = (title: string) => {
  const place = products.findIndex((one) => one.title.en === title);
  if (place < 0) throw new Error(`The demo has no product "${title}"`);
  return place + 1;
};
/** Shopify gives each picture by the number of the product, and the demo knows it by the handle. */
const pictureOf = (number: number) => pictures.get(products[number - 1]?.id ?? "") ?? "📦";

/** A context with the language, the time zone and the product pictures of the shop. */
export async function openContext(browser: Browser, view: Options["view"]) {
  const context = await browser.newContext({
    ...view,
    locale: "en-GB",
    timezoneId: "Europe/London",
  });
  await drawProducts(context);
  return context;
}
const drawProducts = (context: BrowserContext) =>
  context.route("https://cdn.example.test/**", (route) => {
    const number = Number(/\/(\d+)-/.exec(route.request().url())?.[1]);
    const body = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="hsl(${(number * 47) % 360} 50% 88%)"/><text x="100" y="104" font-size="96" text-anchor="middle" dominant-baseline="central">${pictureOf(number)}</text></svg>`;
    return route.fulfill({ contentType: "image/svg+xml", body });
  });

/** Starts all parts, opens the app, and stops all parts after `draw`. */
export async function withApp({ collections, view }: Options, draw: (app: App) => Promise<void>) {
  const closing: (() => Promise<unknown>)[] = [];
  /** Remembers how to stop each part, also when a later part does not start. */
  async function use<T>(start: Promise<T>, stop: (part: T) => Promise<unknown>) {
    const part = await start;
    closing.unshift(() => stop(part));
    return part;
  }
  try {
    // One after the other, so that no container starts after a different part failed.
    const browser = await use(startBrowser(), (one) => one.close());
    const database = await use(startPostgres(), (one) => one.stop());
    const engine = await use(startOpenSearch(), (one) => one.stop());
    const shopify = await use(startFalseShopify(), (one) => one.close());
    const pages = await use(buildPages(), (one) => one.remove());
    const server = await use(
      createPrimrowServer(database.url, shopify.url, engine.url, (url) => ({
        PUBLIC_URL: url,
        TRUSTED_PROXIES: "1",
        ADMIN_DIR: pages.folder,
      })),
      (one) => one.crash(),
    );
    await server.start();

    const shop = await installShop(server, shopify, SHOP, {
      locales: [{ locale: "en", published: true }],
      markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
      definitions: [],
      products: products.map(({ title, vendor, productType, tags, variants }, index) => ({
        id: index + 1,
        title: title.en ?? "",
        ...(vendor && { vendor }),
        productType: productType?.en ?? "",
        tags,
        images: 1,
        option: { name: variants[0]?.options[0]?.name.en ?? "Title" },
        variants: variants.map(({ available, options, prices }) => ({
          value: options[0]?.value.en ?? "One",
          price: Number(Object.values(prices)[0]?.amount),
          isSoldOut: !available,
        })),
      })),
      collections,
    });
    const [{ id, productIds }] = collections;
    const first = `collections/${encodeURIComponent(gid("Collection", id))}/products`;
    for (let tries = 0; ; tries++) {
      // Before the first index, the server cannot answer.
      const answer = await shop.search(first);
      if (answer.ok) {
        const { total } = (await answer.json()) as { total: number };
        if (total === productIds.length) break;
      }
      if (tries === 100) throw new Error("The products did not come into the index");
      await sleep(300);
    }

    const context = await openContext(browser, view);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await openInShopify(page, server, SHOP);
    await draw({ browser, database, server, shop, page });
  } finally {
    for (const stop of closing) await stop();
  }
}

export async function openView(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
  await page.waitForLoadState("networkidle");
}

export async function publish(page: Page) {
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByText("Published. Shoppers see a change").waitFor();
}

/** In the view "Synonyms and redirects". Each text is one entry, such as "sofa, couch". */
export async function addSynonyms(page: Page, all: string[]) {
  const form = page.getByRole("form", { name: "Add texts that mean the same" });
  for (const words of all) {
    await form.getByRole("textbox").fill(words);
    await form.getByRole("button", { name: "Add" }).click();
    await page.getByText(words.replaceAll(", ", " = ")).waitFor();
  }
}

/** In the view "Merchandising". The products come first in this order. */
export async function pinProducts(page: Page, titles: string[]) {
  for (const title of titles) {
    await page.getByRole("combobox", { name: `Rule for ${title}` }).selectOption("Pin");
    await page.getByRole("button", { name: `Move ${title} earlier` }).waitFor();
  }
}

/** In the view "Merchandising". */
export async function burySoldOut(page: Page) {
  const form = page.getByRole("form", { name: "Add a rule for many products" });
  await form.getByLabel("Action").selectOption("Bury");
  await form.getByLabel("Products with").selectOption("Availability");
  await form.getByLabel("Value").selectOption("Sold out");
  await form.getByRole("button", { name: "Add" }).click();
  await page.getByText("Buried").waitFor();
  await page.waitForLoadState("networkidle");
}

/** In the view "Filters". */
export async function addFilters(page: Page, names: string[]) {
  for (const name of names) {
    await page.getByLabel("Add a filter").selectOption(name);
    await page.getByRole("button", { name: "Add the filter" }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
  }
}

/** In the view "Filters". Shoppers then see "Navy" and "Light Blue" as "Blue". */
export async function groupBlue(page: Page) {
  await page.getByText("Groups of Color").click();
  const newGroup = page.getByRole("form", { name: "Add a group to Color" });
  await newGroup.getByRole("textbox", { name: "Name" }).fill("Blue");
  await newGroup.getByRole("combobox", { name: "Value" }).fill("Navy");
  await newGroup.getByRole("combobox", { name: "Value" }).press("Enter");
  const blue = page.getByRole("group", { name: "Blue" });
  await blue.getByRole("combobox", { name: "Value" }).fill("Light Blue");
  await blue.getByRole("combobox", { name: "Value" }).press("Enter");
  // The preview comes after the group. Before that, it also has a value "Blue", with a smaller number.
  const values = ["Blue", "Navy", "Light Blue"];
  const inGroup = products.filter(({ variants }) =>
    variants.some(({ options }) => values.includes(options[0]?.value.en ?? "")),
  );
  const preview = page.getByRole("list", { name: "Preview of Color" });
  await preview.getByText(`Blue (${inGroup.length})`, { exact: true }).waitFor();
}

export interface SearchText {
  text: string;
  /** The searches of 30 days. */
  all: number;
  /** Those of them with a click, a product in the cart and an order. */
  numbers: [clicked: number, carted: number, ordered: number];
  /** The price of the product that the shoppers order. */
  price: number;
}
/** Writes the numbers of the reports for the last 30 days. */
export async function addSearches(database: TestDatabase, texts: SearchText[]) {
  const DAYS = 30;
  const store = `(select store_id from shopify_shop where domain = '${SHOP}')`;
  for (let ago = 0; ago < DAYS; ago++) {
    // The days are different, and all days together give the full number.
    const partUntil = (day: number) => day / DAYS + Math.sin(day * 0.9) / 60;
    const [start, end] = [
      ago === 0 ? 0 : partUntil(ago),
      ago === DAYS - 1 ? 1 : partUntil(ago + 1),
    ];
    const ofDay = (value: number) => Math.round(value * end) - Math.round(value * start);
    for (const { text, all, numbers, price } of texts) {
      const place = `${store}, (now() at time zone 'UTC')::date - ${ago}, '${gid("Market", 1)}', '${text}'`;
      const [clicked = 0, carted = 0, ordered = 0] = numbers.map(ofDay);
      // Nobody can click when a search finds nothing.
      const withoutResults = numbers[0] === 0 ? ofDay(all) : 0;
      // The columns 3 and 4 are the searches with only some of the words, and the suggestions.
      const values = [ofDay(all), withoutResults, 0, 0, clicked, carted, ordered];
      await database.run(`insert into search_total values (${place}, ${values.join(", ")})`);
      if (ordered === 0) continue;
      const revenue = (ordered * price).toFixed(2);
      await database.run(`insert into search_revenue values (${place}, 'GBP', ${revenue})`);
    }
  }
}

/** For all shoppers, so the numbers are higher than those of the report. The first month is the newest. */
export async function addUse(database: TestDatabase, months: [number, number, number][]) {
  for (const [ago, numbers] of months.entries()) {
    await database.run(
      `insert into store_usage (store_id, month, searches, collections, suggestions)
       select store_id, date_trunc('month', now() at time zone 'UTC') - ${ago} * interval '1 month',
         ${numbers.join(", ")}
       from shopify_shop where domain = '${SHOP}'
       on conflict (store_id, month) do update set (searches, collections, suggestions) =
         (excluded.searches, excluded.collections, excluded.suggestions)`,
    );
  }
}
