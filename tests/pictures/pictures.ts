// Makes the pictures of docs/app.md again: `node tests/pictures/pictures.ts`. Run it after a change of
// the app. It needs Docker and Chrome, and it uses only invented data.
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Locator } from "playwright-core";
import {
  type App,
  addFilters,
  addSearches,
  addSynonyms,
  addUse,
  burySoldOut,
  groupBlue,
  numberOf,
  openView,
  pinProducts,
  publish,
  withApp,
} from "./app.ts";

const FOLDER = fileURLToPath(new URL("../../docs/pictures/", import.meta.url));
const SUMMER = [
  "Linen Shirt",
  "Linen Blend Shirt Dress",
  "Striped Beach Towel",
  "Wide Brim Felt Hat",
  "Canvas Backpack",
];

async function save(name: string, part: Locator) {
  // The pointer would give a button a different color.
  await part.page().mouse.move(0, 0);
  await part.screenshot({ path: `${FOLDER}${name}.png`, animations: "disabled" });
  console.log(`docs/pictures/${name}.png`);
}

async function draw({ page, database }: App) {
  await page.getByRole("button", { name: "Go to the count" }).waitFor();
  await page.getByText("not connected yet").waitFor();
  await save("first-steps", page.getByRole("region", { name: "First steps" }));
  await page.getByRole("button", { name: "Close this list" }).click();

  await openView(page, "Synonyms and redirects");
  await addSynonyms(page, ["sofa, couch", "trousers, pants"]);
  await publish(page);

  await openView(page, "Merchandising");
  await page.getByRole("button", { name: /^Summer/ }).click();
  await pinProducts(page, ["Striped Beach Towel", "Linen Shirt"]);
  await burySoldOut(page);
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
  await addFilters(page, ["Color", "Vendor", "Price"]);
  await groupBlue(page);
  await save("filters", page.getByRole("region", { name: "Filters" }));
  await publish(page);

  await addSearches(database, [
    { text: "linen shirt", all: 412, numbers: [236, 74, 21], price: 55 },
    { text: "sofa", all: 268, numbers: [121, 18, 4], price: 990 },
    { text: "rain jacket", all: 190, numbers: [103, 31, 9], price: 130 },
    { text: "rucksack", all: 84, numbers: [0, 0, 0], price: 0 },
  ]);
  await addUse(database, [
    [214, 655, 1190],
    [1386, 4210, 7745],
    [1142, 3608, 6320],
  ]);
  await openView(page, "Reports");
  await page.getByRole("table", { name: "Most frequent texts" }).waitFor();
  await page.getByRole("table", { name: "Use of each month" }).waitFor();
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

await mkdir(FOLDER, { recursive: true });
await withApp(
  {
    collections: [
      { id: 1, title: "Summer", productIds: SUMMER.map(numberOf) },
      { id: 2, title: "Outdoor", productIds: [10, 11, 12, 13] },
    ],
    view: { viewport: { width: 860, height: 1400 }, deviceScaleFactor: 1.25 },
  },
  draw,
);
