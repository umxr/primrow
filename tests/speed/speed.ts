// UMA-306: `bun run speed` fails when a type of request is too slow in a store with 250,000 products.
import { setTimeout as sleep } from "node:timers/promises";
import { connectDatabase } from "../../apps/server/src/database.ts";
import { createCatalog, createKeys, migrate, type Product } from "../../packages/core/src/index.ts";
import { startOpenSearch } from "../acceptance/opensearch.ts";
import { startPostgres } from "../acceptance/postgres.ts";
import { createPrimrowServer } from "../acceptance/primrow-server.ts";

const PRODUCTS = Number(process.env.PRODUCTS ?? 250_000);
/** The 95th percentile on the server. */
const LIMIT_MS = 50;
const REQUESTS = 300;
const WARM_UP_REQUESTS = 100;
const MAX_WAIT_MS = 5 * 60_000;
/** Other work on the computer can make one round slow, but not each round. */
const ROUNDS = 3;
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

/** Changes the places of two letters. */
function withError(text: string) {
  const at = 1 + random(text.length - 2);
  return text.slice(0, at) + text.charAt(at + 1) + text.charAt(at) + text.slice(at + 2);
}
type Pairs = [string, string][];
const COUNTS: Pairs = ["option.Color", "option.Size", "vendor", "price"].map((n) => ["count", n]);
const byColor = (): [string, string] => ["filter.option.Color", pick(COLORS)];
const LIST = `collections/${encodeURIComponent(COLLECTION)}/products`;

/**
 * Some requests of one word are equal, as in a real store. The engine remembers its last answers, but
 * the times are nearly the same without this memory.
 */
const TYPES: Record<string, () => [path: string, Pairs]> = {
  "one word": () => ["search", [["q", pick(random(2) ? KINDS : STYLES)]]],
  "two words": () => ["search", [["q", `${pick(STYLES)} ${pick(KINDS)}`]]],
  "typing error": () => ["search", [["q", `${pick(STYLES)} ${withError(pick(KINDS))}`]]],
  "unknown word": () => [
    "search",
    [["q", `${pick(STYLES)} ${pick(KINDS)} ${word(random(8000), 5)}`]],
  ],
  "8 words of different products": () => [
    "search",
    [["q", Array.from({ length: 8 }, () => pick(random(2) ? STYLES : NAMES)).join(" ")]],
  ],
  "number with a unit": () => [
    "search",
    [["q", `${1 + random(40)}${pick(["kg", " kg"])} ${pick(KINDS)}`]],
  ],
  "incomplete word with 4 counts": () => [
    "search",
    [["q", pick(NAMES).slice(0, 1 + random(5))], ...COUNTS],
  ],
  "sort by price": () => [
    "search",
    [
      ["q", pick(KINDS)],
      ["sort", "price_asc"],
      ["filter.price.min", `${random(200)}`],
    ],
  ],
  "filters with 4 counts": () => [
    "search",
    [["q", pick(KINDS)], byColor(), ["filter.option.Size", pick(SIZES)], ...COUNTS],
  ],
  "collection with 4 counts": () => [
    LIST,
    [byColor(), ["filter.price.min", `${random(200)}`], ...COUNTS],
  ],
  autocomplete: () => ["autocomplete", [["q", pick(NAMES).slice(0, 2 + random(5))]]],
};

/** The most expensive rules that the server accepts: a text has 200 characters at most. */
const LARGE_RULES = JSON.stringify({
  rules: Array.from({ length: 1000 }, (_, rule) => ({
    queries: Array.from({ length: 4 }, (_, text) =>
      // Each text is different, because its first words are the digits of its number.
      [...String(10_000 + rule * 4 + text), ..."abcdefghijklmnopqrstuvwxyz".repeat(4)]
        .slice(0, 100)
        .join(" "),
    ),
    pin: ["1"],
  })),
});
/** As many short values as the server accepts. */
const MANY_VALUES = JSON.stringify({
  rules: Array.from({ length: 480 }, (_, rule) => ({
    queries: [`rule ${rule}`],
    boost: [{ filter: "tag", values: Array.from({ length: 500 }, (_, value) => `${value % 10}`) }],
  })),
});
const LARGE_SYNONYMS = JSON.stringify({
  rules: [],
  synonyms: Array.from({ length: 990 }, (_, group) => ({
    words: Array.from({ length: 11 }, (_, text) => `${group} ${text} b c d`),
  })),
});

/** Together, they have five times more places than the store has products. */
const [COLLECTIONS, IN_EACH] = [1000, 1250];
const collectionId = (number: number) => `gid://shopify/Collection/${number + 2}`;
/** Each collection has different products from all parts of the store. */
const membersOf = (number: number) => [
  ...new Set(
    Array.from(
      { length: IN_EACH },
      (_, at) => `gid://shopify/Product/${(number * 7919 + at * (101 + 2 * number)) % PRODUCTS}`,
    ),
  ),
];
/** The words of one list with the largest rules. */
const RULED = KINDS.slice(0, 50);
/** A list has 5 rules at most, and each rule selects the products of 50 collections at most. */
const COLLECTION_RULES = Array.from({ length: 5 }, (_, rule) => ({
  queries: RULED,
  collections: [COLLECTION],
  pin: Array.from({ length: 50 }, (_, at) => `gid://shopify/Product/${rule * 50 + at}`),
  [["boost", "bury", "hide"][rule % 3] as string]: [
    {
      filter: "collection",
      values: Array.from({ length: 50 }, (_, at) => collectionId(rule * 50 + at)),
    },
  ],
}));

const seconds = (start: number) => `${((performance.now() - start) / 1000).toFixed(0)} s`;
const percentile = (sorted: number[], part: number) =>
  sorted[Math.ceil(sorted.length * part) - 1] ?? Number.NaN;

const stops: (() => Promise<unknown>)[] = [];
let end: Promise<void> | undefined;
/** Stops in the opposite sequence of the starts. After Ctrl+C, two callers wait for the same end. */
function stopAll() {
  end ??= (async () => {
    for (const stop of stops.reverse()) await stop().catch(console.error);
  })();
  return end;
}
async function keep<T extends { stop(): Promise<void> }>(start: Promise<T>) {
  const started = await start;
  stops.push(started.stop);
  return started;
}

const containers = [keep(startPostgres()), keep(startOpenSearch())] as const;
// A container without its start has no ID yet, so all starts must end before the stop.
const started = Promise.allSettled(containers);
process.once("SIGINT", async () => {
  await started;
  await stopAll();
  process.exit(130);
});
try {
  // The engine starts slowly, and the save does not need it.
  const database = await containers[0];
  const pool = connectDatabase(database.url);
  stops.push(() => pool.end());
  await migrate(pool);
  const catalog = createCatalog(pool);
  const storeId = await catalog.createStore({ defaultLocale: "en" });
  const store = catalog.forStore(storeId);
  await store.saveMarkets([{ id: MARKET, currency: "GBP", countries: ["GB"] }]);

  let start = performance.now();
  const BATCH = 1000;
  let next = 0;
  /** Makes its products before it waits, so that each run has the same products. */
  async function saveBatches() {
    while (next < PRODUCTS) {
      const first = next;
      next += BATCH;
      await store.saveProducts(Array.from({ length: BATCH }, (_, i) => makeProduct(first + i)));
    }
  }
  await Promise.all(Array.from({ length: 4 }, saveBatches));
  const productIds = Array.from({ length: PRODUCTS / 10 }, (_, i) => `gid://shopify/Product/${i}`);
  await store.saveCollections([{ id: COLLECTION, title: { en: "All" }, productIds }]);
  for (let first = 0; first < COLLECTIONS; first += 100) {
    await store.saveCollections(
      Array.from({ length: 100 }, (_, at) => ({
        id: collectionId(first + at),
        title: { en: `Collection ${first + at}` },
        productIds: membersOf(first + at),
      })),
    );
  }
  console.log(`Saved ${PRODUCTS} products and ${COLLECTIONS} collections in ${seconds(start)}`);

  start = performance.now();
  const engine = await containers[1];
  const server = await createPrimrowServer(database.url, "http://127.0.0.1:1", engine.url, {
    TRUSTED_PROXIES: "1",
  });
  stops.push(server.crash);
  await server.start();
  console.log(`The server started after ${seconds(start)}`);

  start = performance.now();
  const { key } = await createKeys(pool).create(storeId, { type: "public", name: "Speed" });
  let requests = 0;
  async function request(path: string, pairs: Pairs) {
    const all = [["key", key], ["market", MARKET], ["locale", "en"], ...pairs];
    // Each request comes from a different shopper, because one shopper has a limit.
    const address = `10.${Math.floor(++requests / 62_500)}.${Math.floor(requests / 250) % 250}.${requests % 250}`;
    const started = performance.now();
    const response = await fetch(`${server.url}/v1/${path}?${new URLSearchParams(all)}`, {
      headers: { "x-forwarded-for": address },
    });
    const body = (await response.json()) as { total?: number; products?: unknown[] };
    return { status: response.status, body, ms: performance.now() - started };
  }
  async function waitUntil(isDone: () => Promise<boolean>) {
    while (!(await isDone())) {
      if (performance.now() - start > MAX_WAIT_MS) throw new Error(`No index: ${server.log}`);
      await sleep(200);
    }
  }
  await waitUntil(async () => (await catalog.listChangedStores()).length === 0);
  for (const [path, total] of [
    ["search", PRODUCTS],
    [LIST, productIds.length],
  ] as const) {
    await waitUntil(async () => (await request(path, [])).body.total === total);
  }
  console.log(`The index has them after ${seconds(start)}`);

  async function search(one: [string, Pairs]) {
    const answer = await request(...one);
    if (answer.status !== 200) throw new Error(`The server gave the status ${answer.status}`);
    return answer;
  }
  async function measure(make: () => [string, Pairs]) {
    const times: number[] = [];
    const totals: number[] = [];
    for (let count = 0; count < REQUESTS; count++) {
      const { body, ms } = await search(make());
      times.push(ms);
      totals.push(body.total ?? body.products?.length ?? 0);
    }
    for (const all of [times, totals]) all.sort((a, b) => a - b);
    return { times, totals };
  }
  start = performance.now();
  // The first requests of a new process are slow. The list is complete before the first request, so
  // that each run has the same requests.
  const first = Object.values(TYPES).flatMap((make) =>
    Array.from({ length: WARM_UP_REQUESTS }, make),
  );
  const warmUp = async () => {
    for (let one = first.shift(); one; one = first.shift()) await search(one);
  };
  await Promise.all(Array.from({ length: 4 }, warmUp));
  console.log(`The server is warm after ${seconds(start)}`);

  /**
   * Sends large rules of a different store again and again, until the end of the signal. Calls
   * `onStart` when the server accepted each kind of request one time.
   */
  async function sendLargeRules(signal: AbortSignal, onStart: () => void) {
    const other = await catalog.createStore({ defaultLocale: "en" });
    await catalog.forStore(other).saveMarkets([{ id: MARKET, currency: "GBP", countries: ["GB"] }]);
    const { key } = await createKeys(pool).create(other, { type: "secret", name: "Speed" });
    const NEEDED = ["PUT 200", "POST 200"];
    const answers = new Map<string, number[]>();
    async function send(method: string, path: string, body: string) {
      while (!signal.aborted) {
        const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
        const started = performance.now();
        const answer = await fetch(`${server.url}/v1/${path}`, { method, headers, body });
        await answer.arrayBuffer();
        const name = `${method} ${answer.status}`;
        answers.set(name, [...(answers.get(name) ?? []), performance.now() - started]);
        if (NEEDED.every((needed) => answers.has(needed))) onStart();
      }
    }
    const preview = `preview/search?${new URLSearchParams({ market: MARKET, locale: "en", q: "a" })}`;
    await Promise.all([
      ...Array.from({ length: 2 }, () => send("PUT", "rules/draft", LARGE_RULES)),
      ...Array.from({ length: 2 }, () => send("PUT", "rules/draft", MANY_VALUES)),
      ...Array.from({ length: 4 }, () => send("POST", preview, LARGE_SYNONYMS)),
    ]);
    for (const [name, times] of answers) {
      const longest = Math.max(...times).toFixed(0);
      console.log(`The other store: ${times.length} times ${name}, ${longest} ms at most`);
    }
  }

  const slow: string[] = [];
  async function examine(type: string, make: () => [string, Pairs]) {
    const results: string[] = [];
    let isFast = false;
    for (let round = 0; round < ROUNDS && !isFast; round++) {
      const { times, totals } = await measure(make);
      const p95 = percentile(times, 0.95);
      isFast = p95 <= LIMIT_MS;
      const medians = [percentile(times, 0.5).toFixed(1), percentile(totals, 0.5)];
      results.push(`${p95.toFixed(1)} ms (median ${medians.join(" ms, for ")} products)`);
    }
    if (!isFast) slow.push(type);
    console.log(`${isFast ? "ok" : "TOO SLOW"}: ${type}: ${results.join(", ")}`);
  }
  for (const [type, make] of Object.entries(TYPES)) await examine(type, make);

  const { key: secret } = await createKeys(pool).create(storeId, { type: "secret", name: "Speed" });
  async function change(method: string, path: string, body: object) {
    const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json" };
    const init = { method, headers, body: JSON.stringify(body) };
    const response = await fetch(`${server.url}/v1/${path}`, init);
    if (!response.ok) throw new Error(`${path} gave the status ${response.status}`);
    return (await response.json()) as { version: number };
  }
  const ruled = (): [string, Pairs] => ["search", [["q", pick(RULED)]]];
  const idsOf = async () =>
    JSON.stringify((await search(["search", [["q", RULED[0] ?? ""]]])).body.products);
  const without = await idsOf();
  const { version } = await change("PUT", "rules/draft", { rules: COLLECTION_RULES });
  await change("POST", "rules/publish", { version });
  start = performance.now();
  await waitUntil(async () => (await idsOf()) !== without);
  await examine("one word, with rules for 250 collections", ruled);
  await examine("collection with 4 counts, with rules for 250 collections", () => [LIST, COUNTS]);
  const stop = new AbortController();
  const areAccepted = Promise.withResolvers<void>();
  const large = sendLargeRules(stop.signal, areAccepted.resolve);
  // A new store has no index at first, and the server then refuses its previews.
  const isLate = AbortSignal.timeout(60_000);
  isLate.onabort = () => areAccepted.reject(new Error("The server accepted no large rules"));
  await Promise.race([areAccepted.promise, large]);
  const twoWords = TYPES["two words"] as (typeof TYPES)[string];
  await examine("two words, during large changes of a different store", twoWords);
  stop.abort();
  await large;
  if (slow.length > 0) {
    console.log(`FAILED: the 95th percentile is more than ${LIMIT_MS} ms for: ${slow.join(", ")}`);
    process.exitCode = 1;
  }
} finally {
  await started;
  await stopAll();
}
