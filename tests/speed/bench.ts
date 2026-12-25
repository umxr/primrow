import { execFileSync } from "node:child_process";
import type { Product } from "../../packages/core/src/index.ts";
import { toDocument } from "../../packages/search/src/document.ts";
import { createOpenSearchEngine } from "../../packages/search/src/index.ts";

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
const sh = (...a: string[]) => execFileSync("docker", a).toString().trim();
const t0 = performance.now();
const docs = Array.from({ length: N }, (_, i) => ({
  id: `gid://shopify/Product/${i}`,
  revision: i + 1,
  document: toDocument(makeProduct(i), "en", i < N / 10 ? [{ id: COLLECTION, rank: i }] : [], "en"),
}));
console.log("documents", ((performance.now() - t0) / 1000).toFixed(1), "s");
async function withEngine(
  label: string,
  heap: string,
  extra: string[],
  runs: [string, object, number, number?][],
) {
  const id = sh(
    "run",
    "-d",
    "--publish",
    "127.0.0.1::9200",
    ...extra,
    "--env",
    "discovery.type=single-node",
    "--env",
    "DISABLE_SECURITY_PLUGIN=true",
    "--env",
    "DISABLE_INSTALL_DEMO_CONFIG=true",
    "--env",
    `OPENSEARCH_JAVA_OPTS=-Xms${heap} -Xmx${heap} -XX:G1HeapRegionSize=4m`,
    "opensearchproject/opensearch:3.10.1",
  );
  const url = `http://${sh("port", id, "9200/tcp")}`;
  while (
    !(await fetch(url + "/_cluster/health?wait_for_status=yellow&timeout=1s").then(
      (r) => r.ok,
      () => false,
    ))
  )
    await new Promise((r) => setTimeout(r, 200));
  const engine = createOpenSearchEngine({ url, requestTimeoutMs: 60000 });
  for (const [name, settings, inFlight, size = 500] of runs) {
    const index = await engine.createIndex(crypto.randomUUID() as never, "en");
    if (Object.keys(settings).length)
      await fetch(`${url}/${index}/_settings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(settings),
      });
    const start = performance.now();
    let next = 0;
    await Promise.all(
      Array.from({ length: inFlight }, async () => {
        while (next < N) {
          const at = next;
          next += size;
          await engine.write(index, docs.slice(at, at + size));
        }
      }),
    );
    await fetch(`${url}/${index}/_refresh`, { method: "POST" });
    const ms = performance.now() - start;
    const s: any = await (await fetch(`${url}/${index}/_stats`)).json();
    const p = s._all.primaries;
    console.log(
      "BENCH",
      (label + " " + name).padEnd(40),
      `${((N / ms) * 1000).toFixed(0)} per s`,
      `index ${p.indexing.index_time_in_millis} refresh ${p.refresh.total_time_in_millis}/${p.refresh.total} merge ${p.merges.total_time_in_millis} segments ${p.segments.count}`,
    );
    await fetch(`${url}/${index}`, { method: "DELETE" });
  }
  await engine.close();
  sh("rm", "-f", "-v", id);
}
const main: [string, object, number, number?][] = [
  ["warm-up", {}, 1],
  ["1", {}, 1],
  ["async", { "index.translog.durability": "async" }, 1],
  ["2 at once", {}, 2],
  ["4 at once", {}, 4],
  ["1 again", {}, 1],
];
await withEngine("1g disk", "1g", [], main);
await withEngine(
  "1g tmpfs",
  "1g",
  ["--tmpfs", "/usr/share/opensearch/data:uid=1000,gid=1000"],
  [
    ["warm-up", {}, 1],
    ["1", {}, 1],
    ["2 at once", {}, 2],
  ],
);
await withEngine(
  "3g disk",
  "3g",
  [],
  [
    ["warm-up", {}, 1],
    ["1", {}, 1],
    ["2 at once", {}, 2],
  ],
);
