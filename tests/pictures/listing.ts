// Makes the pictures of the listing in the Shopify App Store: `bun run listing`. Run it after a change
// of the app. It needs Docker and Chrome, and it uses only invented data. Shopify refuses pictures with
// personal data, prices of the app, numbers for speed, its logo, or the frame of a browser.
import { mkdir, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "playwright-core";
import { startTheme } from "../acceptance/theme.ts";
import {
  type App,
  addFilters,
  addSearches,
  addSynonyms,
  burySoldOut,
  groupBlue,
  numberOf,
  openContext,
  openView,
  pinProducts,
  publish,
  withApp,
} from "./app.ts";

const FOLDER = fileURLToPath(new URL("./listing/", import.meta.url));
/** What Shopify wants. */
const [WIDTH, HEIGHT, MAX_TEXT] = [1600, 900, 64];
/** The part of the page in a picture. It is small, so that the text is large. */
const PART = { width: 960, height: 540 };
const SCALE = WIDTH / PART.width;
/** The page is higher than a picture, so that no bar stays in view above a different part. */
const VIEW = { viewport: { width: PART.width, height: 1700 }, deviceScaleFactor: SCALE };
const SUMMER = [
  "Linen Shirt",
  "Linen Blend Shirt Dress",
  "Polarised Sunglasses",
  "Block Heel Sandals",
  "Cotton Chino Shorts",
  "Striped Beach Towel",
  "Floral Summer Dress",
  "One Piece Swimsuit",
  "Canvas Backpack",
  "Sunscreen SPF 50",
];
/** The first row of the search "coffee". Names of one line leave space for the prices. */
const COFFEE = [
  "Espresso Machine",
  "Stovetop Coffee Maker",
  "Oak Coffee Table",
  "Filter Coffee Machine",
  "Electric Milk Frother",
];
const FILTERS = ["Color", "Type", "Vendor", "Price", "Availability"];

/**
 * The picture starts `above` pixels before the top of `start`. The text is for a person who cannot see
 * the picture, and the listing has a field for it.
 */
async function save(name: string, text: string, start: Locator, above: number) {
  if (text.length > MAX_TEXT) throw new Error(`The text of "${name}" is too long: ${text.length}`);
  const page = start.page();
  // The pointer would give a button a different color, and the focus a frame.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const box = await start.boundingBox();
  if (!box) throw new Error(`The start of "${name}" is not on the page`);
  // Three pixels of the page are five of the picture, and the picture must start at a full pixel.
  const y = Math.round((box.y - above) / 3) * 3;
  const file = `${FOLDER}${name}.png`;
  const clip = { x: 0, y, ...PART };
  const picture = await page.screenshot({ path: file, clip, animations: "disabled" });
  // A PNG file has its size at the same place always.
  const size = [picture.readUInt32BE(16), picture.readUInt32BE(20)];
  if (size[0] !== WIDTH || size[1] !== HEIGHT) throw new Error(`"${name}" is ${size.join(" x ")}`);
  console.log(`${file}\n  ${text}`);
}

async function addRedirects(page: Page, all: [queries: string, url: string][]) {
  const form = page.getByRole("form", { name: "Add a redirect" });
  for (const [queries, url] of all) {
    await form.getByLabel("Search texts").fill(queries);
    await form.getByLabel("Page").fill(url);
    await form.getByRole("button", { name: "Add" }).click();
    await page.getByRole("button", { name: `Remove: ${queries}` }).waitFor();
  }
}

/** The page of a shop with the theme block. The shopper gets the filters that the app published. */
async function drawShop({ browser, server, shop }: App) {
  for (let tries = 0; ; tries++) {
    // The server can keep the old rules for some seconds.
    const { filters } = await shop.get("search", { q: "coffee", count: "store" });
    if (filters?.length === FILTERS.length) break;
    if (tries === 100) throw new Error("The shoppers did not get the filters");
    await sleep(300);
  }
  const theme = await startTheme({
    connection: { url: server.url, key: shop.publicKey },
    products: [],
    collections: {},
    country: "GB",
    language: "en",
    root: "/",
    settings: {},
    layout: await readFile(new URL("./theme.html", import.meta.url), "utf8"),
  });
  try {
    const page = await (await openContext(browser, VIEW)).newPage();
    await page.goto(`${theme.url}/search?q=coffee`, { waitUntil: "networkidle" });
    await page.getByRole("group", { name: "Brand" }).waitFor();
    await save(
      "2-search",
      "A search for coffee in a shop, with filters, counts and products",
      page.locator("body"),
      0,
    );
  } finally {
    await theme.close();
  }
}

async function draw(app: App) {
  const { page, database } = app;
  // The app reads the name again with the page.
  await database.run("update person set name = 'Maya'");
  await page.reload();
  await page.getByRole("button", { name: "Close this list" }).click();

  // The history gets three versions, and the last one has a change of each part.
  await openView(page, "Synonyms and redirects");
  await addSynonyms(page, ["jumper, sweater, pullover"]);
  await addRedirects(page, [
    ["returns, refund, exchange", "/pages/returns"],
    ["gift card, voucher", "/pages/gift-cards"],
    ["opening hours", "/pages/our-shops"],
  ]);
  await publish(page);
  await openView(page, "Merchandising");
  await page.getByLabel("Search text").fill("coffee");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await pinProducts(page, COFFEE);
  await openView(page, "Filters");
  await addFilters(page, FILTERS);
  await publish(page);

  await groupBlue(page);
  await save(
    "3-filters",
    "The filter Color with the group Blue and a preview of its values",
    page.getByRole("region", { name: "Filters" }),
    9,
  );

  await openView(page, "Synonyms and redirects");
  await addSynonyms(page, ["sneakers, trainers"]);
  await save(
    "4-synonyms",
    "Synonyms for jumper and sneakers, and redirects to shop pages",
    page.getByRole("region", { name: "Synonyms", exact: true }),
    -6,
  );

  await openView(page, "Merchandising");
  await page.getByRole("button", { name: /^Summer/ }).click();
  await pinProducts(page, ["Striped Beach Towel", "Floral Summer Dress"]);
  await burySoldOut(page);
  await save(
    "1-merchandising",
    "The collection Summer, with two pinned products at the start",
    page.locator('section[aria-labelledby="list"]'),
    9,
  );
  await publish(page);
  await drawShop(app);

  // The prices are those of the products, so that the revenue is correct.
  await addSearches(database, [
    { text: "running shoes", all: 1240, numbers: [682, 211, 74], price: 95 },
    { text: "linen shirt", all: 968, numbers: [561, 168, 59], price: 55 },
    { text: "rain jacket", all: 731, numbers: [402, 117, 38], price: 169 },
    { text: "sofa", all: 655, numbers: [295, 41, 9], price: 828 },
    { text: "coffee", all: 512, numbers: [302, 133, 67], price: 26.4 },
    { text: "umbrella", all: 96, numbers: [0, 0, 0], price: 0 },
  ]);
  await openView(page, "Reports");
  await page.getByRole("table", { name: "Most frequent texts" }).waitFor();
  await save(
    "5-reports",
    "A report of 30 days with click rate, order rate and revenue",
    page.locator(".tiles"),
    9,
  );

  // All versions are from this minute, and those of a shop are from different days.
  await database.run(`
    with published as (
      select store_id, version, row_number() over (order by version desc) as place
      from rule_version where published_at is not null
    )
    update rule_version set published_at =
      (current_date - (array[1, 5, 12])[place] + (array['16:40', '10:25', '09:10'])[place]::time)
        at time zone 'Europe/London'
    from published
    where (rule_version.store_id, rule_version.version) = (published.store_id, published.version)`);
  await openView(page, "History");
  await page.getByText("Changes", { exact: true }).first().click();
  await page
    .getByRole("list", { name: /^Changes of version/ })
    .getByText("Summer")
    .waitFor();
  await save(
    "6-history",
    "Three published versions, with the changes of the newest one",
    page.getByRole("region", { name: "History" }),
    12,
  );
}

await mkdir(FOLDER, { recursive: true });
await withApp(
  { collections: [{ id: 1, title: "Summer", productIds: SUMMER.map(numberOf) }], view: VIEW },
  draw,
);
