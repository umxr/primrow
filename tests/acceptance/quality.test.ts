// UMA-306 and UMA-325: a change must not make the search results worse, in English and in German.
import { readFile, writeFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRODUCTS, type Row } from "../../apps/demo/products.ts";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { GERMAN_PRODUCTS, GERMAN_SEARCHES } from "./quality-german.ts";
import { type Expectation, SEARCHES } from "./quality-store.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import type { TestProduct } from "./shopify-store.ts";

/** The score of `main`. This command writes it again: SCORES=write bun run test quality */
const STORES = [
  { locale: "en", file: "quality-scores.json", rows: PRODUCTS, searches: SEARCHES },
  {
    locale: "de",
    file: "quality-scores-german.json",
    rows: GERMAN_PRODUCTS,
    searches: GERMAN_SEARCHES,
  },
];
type Scores = { mean: number; searches: Record<string, number> };

/** A shopper sees these products without a second page. */
const PLACES = 10;
const [BEST, GOOD] = [3, 1];

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
const shops = new Map<string, Shop>();

const toProduct = (
  [title, productType, vendor, tags, description, options = "One"]: Row,
  index: number,
): TestProduct => ({
  ...{ id: index + 1, title, productType, vendor, description, tags: tags.split(",") },
  option: { name: Number.isInteger(Number(options.split(",")[0])) ? "Size" : "Color" },
  variants: options.split(",").map((value) => ({ value, price: 10 + (index % 90) })),
});

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  const settings = { TRUSTED_PROXIES: "1" };
  server = await createPrimrowServer(database.url, shopify.url, engine.url, settings);
  await server.start();
  for (const { locale, rows } of STORES) {
    const products = rows.map(toProduct);
    const shop = await installShop(server, shopify, `quality-${locale}.myshopify.com`, {
      locales: [{ locale, published: true }],
      markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
      definitions: [],
      products,
      collections: [],
    });
    shops.set(locale, shop);
  }
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

/** A product on the first place is worth more than the same product on the last place. */
const gainOf = (grades: number[]) =>
  grades.slice(0, PLACES).reduce((sum, grade, place) => sum + grade / Math.log2(place + 2), 0);

/** Gives 1 when the best products are on the first places, and 0 when none is in the answer (nDCG). */
function scoreOf({ best, good = [] }: Expectation, titles: string[]) {
  const gradeOf = (title: string) =>
    best.includes(title) ? BEST : good.includes(title) ? GOOD : 0;
  const ideal = gainOf([...best, ...good].map(gradeOf));
  return Math.round((gainOf(titles.map(gradeOf)) / ideal) * 1000) / 1000;
}

it("gives a worse score to a worse order", () => {
  const one = { q: "", best: ["a", "b"], good: ["c"] };
  const scores = [
    ["a", "b", "c"],
    ["a", "c", "b"],
    ["a", "b"],
    ["c", "a", "b"],
    ["x", "a", "b"],
    ["a"],
    ["c"],
    ["x"],
    [],
  ].map((titles) => scoreOf(one, titles));
  expect(scores).toEqual(scores.toSorted((a, b) => b - a));
  expect([scores[0], scoreOf(one, ["b", "a", "c"]), scores.at(-1)]).toEqual([1, 1, 0]);
});

describe.each(STORES)("the store in $locale", ({ locale, file, rows, searches }) => {
  const path = new URL(file, import.meta.url);
  const shopOf = () => shops.get(locale) as Shop;

  it("has an index of the store", { timeout: 60_000 }, async () => {
    const total = async () => {
      const response = await shopOf().search("search", { locale });
      return response.ok ? ((await response.json()) as { total: number }).total : 0;
    };
    await expect.poll(total, { timeout: 60_000 }).toBe(rows.length);
  });

  it("expects only products that the store has", () => {
    const titles = rows.map(([title]) => title);
    expect(new Set(titles).size).toBe(titles.length);
    expect(new Set(searches.map(({ q }) => q)).size).toBe(searches.length);
    const expected = searches.flatMap(({ best, good = [] }) => [...best, ...good]);
    expect(expected.filter((title) => !titles.includes(title))).toEqual([]);
  });

  it("finds the products as well as before", { timeout: 60_000 }, async () => {
    const scores: Scores["searches"] = {};
    const answers = new Map<string, string[]>();
    for (const expectation of searches) {
      const { products } = await shopOf().get("search", {
        q: expectation.q,
        locale,
        limit: `${PLACES}`,
      });
      const titles = (products as unknown as { title: string }[]).map(({ title }) => title);
      answers.set(expectation.q, titles);
      scores[expectation.q] = scoreOf(expectation, titles);
    }
    const all = Object.values(scores);
    const mean =
      Math.round((all.reduce((sum, score) => sum + score, 0) / all.length) * 1000) / 1000;
    if (process.env.SCORES === "write") {
      await writeFile(path, `${JSON.stringify({ mean, searches: scores }, null, 2)}\n`);
    }

    const before: Scores = JSON.parse(await readFile(path, "utf8"));
    const changes = Object.entries(scores)
      .filter(([q, score]) => score !== before.searches[q])
      .map(
        ([q, score]) => `"${q}": ${before.searches[q]} → ${score}: ${answers.get(q)?.join(", ")}`,
      );
    const message = [`The mean score was ${before.mean} and is ${mean}.`, ...changes].join("\n");
    expect(mean, message).toBeGreaterThanOrEqual(before.mean);
    // Without the new score, a later change can make the results worse again.
    expect(changes, `${message}\nWrite the scores: SCORES=write bun run test quality`).toEqual([]);
  });
});
