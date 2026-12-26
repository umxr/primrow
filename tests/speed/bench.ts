import { createCatalog, migrate, type Product } from "../../packages/core/src/index.ts";
import { toDocument } from "../../packages/search/src/document.ts";
import { createOpenSearchEngine } from "../../packages/search/src/index.ts";
import { startOpenSearch } from "../../tests/acceptance/opensearch.ts";
import { startPostgres } from "../../tests/acceptance/postgres.ts";

const [MARKET, COLLECTION] = ["gid://shopify/Market/1", "gid://shopify/Collection/1"];
/** Gives the same numbers in each run, so that each run has the same products and searches. */
let state = 1;
const random = (max: number) => {
  state = (state * 48271) % 2147483647;
  return state % max;
};
/** Some words are in many products and most words are in few, as in a real store. */
const pick = <T>(list: readonly T[]) =>
  list[Math.floor((random(1e6) / 1e6) ** 2 * list.length)] as T;

const SYLLABLES = "ba ce di fo gu ha ki lo mu na pe ri so tu va we xi yo za bre".split(" ");
const word = (number: number, length: number) =>
  Array.from({ length }, (_, at) => SYLLABLES[Math.floor(number / 20 ** at) % 20]).join("");
const [KINDS, STYLES, NAMES, VENDORS, TAGS] = [
  Array.from({ length: 300 }, (_, i) => word(i * 7 + 1, 3)),
  Array.from({ length: 1000 }, (_, i) => word(i * 11 + 3, 3)),
  Array.from({ length: 8000 }, (_, i) => word(i * 13 + 5, 4)),
  Array.from({ length: 500 }, (_, i) => word(i * 17 + 7, 4)),
  Array.from({ length: 200 }, (_, i) => word(i * 19 + 9, 3)),
];
const COLORS = "Red Blue Green Black White Grey Navy Pink Beige Brown Yellow Orange".split(" ");
const SIZES = ["S", "M", "L", "XL"];

const makeProduct = (number: number): Product => {
  const [kind, style, vendor] = [pick(KINDS), pick(STYLES), pick(VENDORS)];
  const words = Array.from({ length: 30 }, () => pick(random(2) ? STYLES : NAMES));
  const price = 5 + random(300);
  // Merchants write both, and a shopper can write the other one.
  const weight = random(4) ? "" : ` ${1 + random(40)}${pick([" kg", "kg"])}`;
  const color = { name: { en: "Color" }, value: { en: pick(COLORS) } };
  return {
    id: `gid://shopify/Product/${number}`,
    handle: { en: `product-${number}` },
    title: { en: `${style} ${pick(NAMES)} ${kind}${weight}` },
    description: { en: words.join(" ") },
    vendor,
    productType: { en: kind },
    tags: [pick(TAGS), pick(TAGS)],
    images: [{ url: `https://cdn.example.com/${number}.jpg` }],
    publishedIn: [MARKET],
    metafields: {},
    variants: SIZES.map((size, index) => ({
      id: `gid://shopify/ProductVariant/${number}${index}`,
      sku: `${number}-${size}`,
      available: random(5) > 0,
      options: [color, { name: { en: "Size" }, value: { en: size } }],
      prices: { [MARKET]: { amount: `${price + index}.00`, currency: "GBP" } },
    })),
  };
};

const N = Number(process.env.N ?? 60000);
const [db, os] = await Promise.all([startPostgres(), startOpenSearch()]);
const { connectDatabase } = await import("../../apps/server/src/database.ts");
const pool = connectDatabase(db.url);
const engine = createOpenSearchEngine({ url: os.url, requestTimeoutMs: 60000 });
try {
  await migrate(pool);
  const catalog = createCatalog(pool);
  const id = await catalog.createStore({ defaultLocale: "en" });
  const store = catalog.forStore(id);
  await store.saveMarkets([{ id: MARKET, currency: "GBP", countries: ["GB"] }]);
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < N) {
        const f = next;
        next += 1000;
        await store.saveProducts(Array.from({ length: 1000 }, (_, i) => makeProduct(f + i)));
      }
    }),
  );
  await store.saveCollections([
    {
      id: COLLECTION,
      title: { en: "All" },
      productIds: Array.from({ length: N / 10 }, (_, i) => `gid://shopify/Product/${i}`),
    },
  ]);
  const client = await pool.connect();
  const own = catalog.forStore(id, client);
  const modes: [string, number, string][] = [
    ["warm-up", 1, "-1"],
    ["1", 1, "-1"],
    ["2", 2, "-1"],
    ["3", 3, "-1"],
    ["4", 4, "-1"],
    ["1", 1, "-1"],
    ["2", 2, "-1"],
    ["4", 4, "-1"],
    ["1 refresh", 1, "1s"],
    ["2 refresh", 2, "1s"],
  ];
  for (const [mode, parts, refresh] of modes) {
    const index = await engine.createIndex(id, "en");
    await fetch(`${os.url}/${index}/_settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ "index.refresh_interval": refresh }),
    });
    const spent: Record<string, number> = { read: 0, documents: 0, engine: 0, forget: 0 };
    const timed = async <T>(n: string, w: () => Promise<T>) => {
      const s = performance.now();
      const r = await w();
      spent[n]! += performance.now() - s;
      return r;
    };
    const read = async (after: string) => {
      const p = await timed("read", () => own.readProductsAfter(after));
      const s = performance.now();
      const w = p.map((s: any) => ({
        id: s.id,
        revision: s.revision,
        document: toDocument(s.product, s.defaultLocale, s.collections, s.storeLocale),
      }));
      spent.documents! += performance.now() - s;
      return w;
    };
    let pages = 0;
    let page = await read("");
    const start = performance.now();
    while (page.length > 0) {
      const size = Math.ceil(page.length / parts);
      const split = Array.from({ length: parts }, (_, i) =>
        page.slice(i * size, (i + 1) * size),
      ).filter((p) => p.length);
      const [following] = await Promise.all([
        read(page.at(-1)?.id),
        timed("engine", () => Promise.all(split.map((p) => engine.write(index, p)))),
      ]);
      await timed("forget", () => own.forgetChanges(page));
      page = following;
      pages++;
    }
    console.log(
      "BENCH parts",
      mode.padEnd(10),
      "ms for each page:",
      Math.round((performance.now() - start) / pages),
      JSON.stringify(
        Object.fromEntries(Object.entries(spent).map(([k, v]) => [k, Math.round(v / pages)])),
      ),
    );
    await engine.deleteIndexes(id, [index]);
  }
  client.release();
} finally {
  await pool.end();
  await engine.close();
  await Promise.all([db.stop(), os.stop()]);
}
