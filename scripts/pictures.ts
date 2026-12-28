// Makes the PNG files from the files in `assets`. Run it after a change there: node scripts/pictures.ts
import { fileURLToPath } from "node:url";
import { startBrowser } from "../tests/acceptance/browser.ts";

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const browser = await startBrowser();
try {
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1200, height: 630 });
  await page.goto(`file://${at("assets/share.html")}`);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: at("apps/demo/app/share.png") });

  // The home page has the same picture with its own text.
  await page.evaluate(() => {
    const [title, text] = [document.querySelector("h1"), document.querySelector("p")];
    if (title) title.textContent = "You decide the first row";
    if (text) text.textContent = "Open source search and merchandising for Shopify.";
  });
  await page.screenshot({ path: at("apps/site/public/share.png") });

  // Shopify and Product Hunt make the corners round themselves, so this square has sharp corners.
  await page.setViewportSize({ width: 1200, height: 1200 });
  await page.goto(`file://${at("assets/icon.svg")}`);
  await page.evaluate(() => document.querySelector("rect")?.removeAttribute("rx"));
  await page.screenshot({ path: at("assets/icon-1200.png") });
} finally {
  await browser.close();
}
