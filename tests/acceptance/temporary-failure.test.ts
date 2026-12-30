// Temporary. It proves that CI shows the report, and the next commit removes it.
import { expect, it } from "vitest";
import { startBrowser } from "./browser.ts";

it("must fail", async () => {
  const browser = await startBrowser();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route("https://example.com/**", (route) =>
    route.request().url().endsWith("/never")
      ? undefined
      : route.fulfill({ contentType: "text/html", body: "<p>The text of the page</p>" }),
  );
  await page.goto("https://example.com/");
  await page.evaluate(() => void fetch("/never"));
  await page.waitForTimeout(500);
  await context.close();
  await browser.close();
  expect(1).toBe(2);
});
