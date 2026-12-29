// Makes the pictures of docs/app.md again: `node tests/pictures/pictures.ts`. Run it after a change of
// the app. It needs Docker and Chrome, and it uses only invented data.
import { mkdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { pictures, products } from "../../apps/demo/catalogue.ts";
import { buildPages, openInShopify, startBrowser } from "../acceptance/browser.ts";
import { startOpenSearch } from "../acceptance/opensearch.ts";
import { startPostgres } from "../acceptance/postgres.ts";
import { createPrimrowServer } from "../acceptance/primrow-server.ts";
import { installShop } from "../acceptance/shop.ts";
import { startFalseShopify } from "../acceptance/shopify-server.ts";
import { gid } from "../acceptance/shopify-store.ts";

const FOLDER = fileURLToPath(new URL("../../docs/pictures/", import.meta.url));
const SHOP = "example-shop.myshopify.com";
const SUMMER = [
  "Linen Shirt",
  "Linen Blend Shirt Dress",
  "Striped Beach Towel",
  "Wide Brim Felt Hat",
  "Canvas Backpack",
];

const closing: (() => Promise<unknown>)[] = [];
/** Remembers how to stop each part, also when a later part does not start. */
async function use<T>(start: Promise<T>, stop: (part: T) => Promise<unknown>) {
  const part = await start;
  closing.unshift(() => stop(part));
  return part;
}

/** Shopify gives each picture by the number of the product, and the demo knows it by the handle. */
const pictureOf = (number: number) => pictures.get(products[number - 1]?.id ?? "") ?? "📦";

async function openView(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
  await page.waitForLoadState("networkidle");
}
async function save(name: string, part: Locator) {
  // The pointer would give a button a different color.
  await part.page().mouse.move(0, 0);
  await part.screenshot({ path: `${FOLDER}${name}.png`, animations: "disabled" });
  console.log(`docs/pictures/${name}.png`);
}

async function run() {
  await mkdir(FOLDER, { recursive: true });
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

  const numberOf = (title: string) => products.findIndex((one) => one.title.en === title) + 1;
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
    collections: [
      { id: 1, title: "Summer", productIds: SUMMER.map(numberOf) },
      { id: 2, title: "Outdoor", productIds: [10, 11, 12, 13] },
    ],
  });
  const summer = `collections/${encodeURIComponent(gid("Collection", 1))}/products`;
  for (let tries = 0; ; tries++) {
    // Before the first index, the server cannot answer.
    const answer = await shop.search(summer);
    if (answer.ok && ((await answer.json()) as { total: number }).total === SUMMER.length) break;
    if (tries === 100) throw new Error("The products did not come into the index");
    await sleep(300);
  }

  const context = await browser.newContext({
    viewport: { width: 860, height: 1400 },
    deviceScaleFactor: 1.25,
    locale: "en-GB",
    timezoneId: "Europe/London",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.route("https://cdn.example.test/**", (route) => {
    const number = Number(/\/(\d+)-/.exec(route.request().url())?.[1]);
    const body = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="hsl(${(number * 47) % 360} 50% 88%)"/><text x="100" y="104" font-size="96" text-anchor="middle" dominant-baseline="central">${pictureOf(number)}</text></svg>`;
    return route.fulfill({ contentType: "image/svg+xml", body });
  });
  const publish = async () => {
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await page.getByText("Published. Shoppers see a change").waitFor();
  };

  await openInShopify(page, server, SHOP);
  await page.getByRole("button", { name: "Go to the count" }).waitFor();
  await page.getByText("not connected yet").waitFor();
  await save("first-steps", page.getByRole("region", { name: "First steps" }));
  await page.getByRole("button", { name: "Close this list" }).click();

  await openView(page, "Synonyms and redirects");
  const synonyms = page.getByRole("form", { name: "Add texts that mean the same" });
  for (const words of ["sofa, couch", "trousers, pants"]) {
    await synonyms.getByRole("textbox").fill(words);
    await synonyms.getByRole("button", { name: "Add" }).click();
    await page.getByText(words.replace(", ", " = ")).waitFor();
  }
  await publish();

  await openView(page, "Merchandising");
  await page.getByRole("button", { name: /^Summer/ }).click();
  for (const title of ["Striped Beach Towel", "Linen Shirt"]) {
    await page.getByRole("combobox", { name: `Rule for ${title}` }).selectOption("Pin");
    await page.getByRole("button", { name: `Move ${title} earlier` }).waitFor();
  }
  const form = page.getByRole("form", { name: "Add a rule for many products" });
  await form.getByLabel("Action").selectOption("Bury");
  await form.getByLabel("Products with").selectOption("Availability");
  await form.getByLabel("Value").selectOption("Sold out");
  await form.getByRole("button", { name: "Add" }).click();
  await page.getByText("Buried").waitFor();
  await page.waitForLoadState("networkidle");
  await save("merchandising", page.locator('section[aria-labelledby="list"]'));

  await openView(page, "Synonyms and redirects");
  await page.getByText("Add many synonyms from a file").click();
  const table = 'Search texts,Also finds\r\n"sneakers, trainers",\r\nlaptop,notebook\r\nsofa,\r\n';
  await page
    .getByLabel("CSV file")
    .first()
    .setInputFiles({ name: "synonyms.csv", mimeType: "text/csv", buffer: Buffer.from(table) });
  await page.getByRole("list", { name: "Rows with an error" }).waitFor();
  // The app does not show this link in the frame of the Shopify admin.
  await page.addStyleTag({ content: "a[download] { display: none }" });
  await save("synonyms", page.getByRole("region", { name: "Synonyms", exact: true }));

  await openView(page, "Filters");
  for (const name of ["Color", "Vendor", "Price"]) {
    await page.getByLabel("Add a filter").selectOption(name);
    await page.getByRole("button", { name: "Add the filter" }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
  }
  await page.getByText("Groups of Color").click();
  const newGroup = page.getByRole("form", { name: "Add a group to Color" });
  await newGroup.getByRole("textbox", { name: "Name" }).fill("Blue");
  await newGroup.getByRole("combobox", { name: "Value" }).fill("Navy");
  await newGroup.getByRole("combobox", { name: "Value" }).press("Enter");
  const blue = page.getByRole("group", { name: "Blue" });
  await blue.getByRole("combobox", { name: "Value" }).fill("Light Blue");
  await blue.getByRole("combobox", { name: "Value" }).press("Enter");
  const preview = page.getByRole("list", { name: "Preview of Color" });
  await preview.getByText(/^Blue \(/).waitFor();
  await preview.getByText(/^Light Blue/).waitFor({ state: "detached" });
  await save("filters", page.getByRole("region", { name: "Filters" }));
  await publish();

  /** The searches, and those of them with a click, a product in the cart and an order. */
  const texts = [
    { text: "linen shirt", all: 412, numbers: [236, 74, 21], price: 55 },
    { text: "sofa", all: 268, numbers: [121, 18, 4], price: 990 },
    { text: "rain jacket", all: 190, numbers: [103, 31, 9], price: 130 },
    { text: "rucksack", all: 84, numbers: [0, 0, 0], price: 0 },
  ];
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
      await database.run(`insert into search_revenue values (${place}, 'GBP', ${ordered * price})`);
    }
  }
  await openView(page, "Reports");
  await page.getByRole("table", { name: "Most frequent texts" }).waitFor();
  // The part below the table is only text.
  await page.addStyleTag({
    content: "[aria-labelledby=reports] > :is(p, [role=group]) { display: none }",
  });
  await save("reports", page.getByRole("region", { name: "Reports" }));

  await openView(page, "History");
  await page.getByText("Changes", { exact: true }).first().click();
  await page
    .getByRole("list", { name: /^Changes of version/ })
    .getByText("Summer")
    .waitFor();
  await page.getByRole("button", { name: /^Bring version/ }).click();
  await page.getByText("Shoppers then get version").waitFor();
  await save("history", page.getByRole("region", { name: "History" }));
}

try {
  await run();
} finally {
  for (const stop of closing) await stop();
}
