// UMA-348: a merchant pins, boosts, buries and hides products, with a draft and versions.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct, type TestStore } from "./shopify-store.ts";

/** A change of the merchant must be visible in this time. */
const IN_TIME = { timeout: 10_000, interval: 200 };
const collection = gid("Collection", 1);
const COLLECTION = `collections/${encodeURIComponent(collection)}/products`;

/** The words of the public API. */
type Target = { products: string[] } | { filter: string; values: string[] };
interface Rule {
  name?: string;
  queries?: string[];
  collections?: string[];
  pin?: string[];
  hide?: Target[];
  boost?: Target[];
  bury?: Target[];
}
type Draft = { version: number; published: boolean; rules: Rule[] };

const color = { name: "Color" };
const PRODUCTS: TestProduct[] = [
  { id: 1, title: "Linen shirt", vendor: "Marlow", tags: ["old"], productType: "Top" },
  { id: 2, title: "Cotton shirt", vendor: "Marlow", tags: ["new"], productType: "Top" },
  { id: 3, title: "Shirt", vendor: "Northfell", tags: ["sale"] },
  { id: 4, title: "Long wool shirt for winter", vendor: "Northfell", tags: ["new", "old"] },
  { id: 5, title: "Leather belt", vendor: "Marlow", tags: ["new"] },
  { id: 6, title: "Silk shirt", vendor: "Oakes" },
  { id: 7, title: "Wool scarf", vendor: "Oakes", tags: ["sale"] },
  { id: 8, title: "Export shirt", vendor: "Marlow", notIn: [1] },
].map((product) => ({
  ...product,
  option: color,
  variants: [
    {
      value: product.id % 2 ? "Red" : "Blue",
      price: [20, 40, 30, 10, 15, 50, 5, 20][product.id - 1] as number,
      isSoldOut: product.id === 6,
    },
  ],
}));
/** The orders without a rule. A shorter title is better, and the ID decides between equal titles. */
const SHIRTS = [3, 1, 2, 6, 4];
const IN_COLLECTION = [7, 6, 5, 4, 3, 2, 1];

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Shop;
let other: Shop;

const store = (): TestStore => ({
  locales: ["en", "fr"].map((locale) => ({ locale, published: true })),
  markets: [
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["US"], currency: "USD", rate: 1 },
  ],
  definitions: [],
  products: PRODUCTS,
  collections: [
    { id: 1, title: "All", productIds: [8, ...IN_COLLECTION] },
    { id: 2, title: "Some", productIds: [1, 2] },
  ],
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
  shop = await installShop(server, shopify, "rules.myshopify.com", store());
  other = await installShop(server, shopify, "other.myshopify.com", store());
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

const product = (id: number) => gid("Product", id);
const products = (...ids: number[]): Target => ({ products: ids.map(product) });
const tag = (...values: string[]): Target => ({ filter: "tag", values });
const idsOf = ({ products }: Results) => products.map(({ id }) => Number(id.split("/").pop()));

it("has an index of both stores", { timeout: 60_000 }, async () => {
  for (const one of [shop, other]) {
    const orders = async () =>
      Promise.all(
        [one.search("search", { q: "shirt" }), one.search(COLLECTION)].map(async (response) => {
          const results = (await (await response).json()) as Partial<Results>;
          return idsOf({ products: [], total: 0, ...results });
        }),
      );
    await expect.poll(orders, { timeout: 30_000 }).toEqual([SHIRTS, IN_COLLECTION]);
  }
});

async function saveDraft(rules: Rule[], basedOn?: number): Promise<Draft> {
  const saved = await shop.send("PUT", "rules/draft", { rules, basedOn });
  expect(saved.status, await saved.clone().text()).toBe(200);
  return (await saved.json()) as Draft;
}
const readDraft = async (one = shop) =>
  (await (await one.send("GET", "rules/draft")).json()) as Draft;
const publish = (version: number) => shop.send("POST", "rules/publish", { version });

/** A secret key shows the draft immediately. */
const withDraft = (path: string, parameters: Parameters = {}) =>
  shop.get(path, { ...parameters, rules: "draft" }, shop.secretKey);
async function orderWith(rules: Rule[], path: string, parameters: Parameters = {}) {
  await saveDraft(rules);
  const results = await withDraft(path, parameters);
  expect(results.total).toBe(results.products.length);
  return idsOf(results);
}
const searchWith = (rule: Rule, parameters: Parameters = {}) =>
  orderWith([{ queries: ["shirt"], ...rule }], "search", { q: "shirt", ...parameters });
const listWith = (rule: Rule, parameters: Parameters = {}) =>
  orderWith([{ collections: [collection], ...rule }], COLLECTION, parameters);

describe("each action", () => {
  it("pins products in the order of the merchant", async () => {
    expect(await searchWith({ pin: [4, 6].map(product) })).toEqual([4, 6, 3, 1, 2]);
    expect(await listWith({ pin: [1, 4].map(product) })).toEqual([1, 4, 7, 6, 5, 3, 2]);
  });

  it("pins a product that does not have the words, but only a product of the collection", async () => {
    expect(await searchWith({ pin: [5, 4].map(product) })).toEqual([5, 4, 3, 1, 2, 6]);
    const some = gid("Collection", 2);
    const path = `collections/${encodeURIComponent(some)}/products`;
    expect(await orderWith([{ collections: [some], pin: [5, 2].map(product) }], path)).toEqual([
      2, 1,
    ]);
  });

  it("pins no product that the market or the filters of the shopper exclude", async () => {
    const pin = [8, 5, 99].map(product);
    expect(await searchWith({ pin })).toEqual([5, ...SHIRTS]);
    expect(await searchWith({ pin }, { "filter.option.Color": "Blue" })).toEqual([2, 6, 4]);
    expect(await searchWith({ pin }, { market: gid("Market", 2) })).toEqual([8, 5, ...SHIRTS]);
  });

  it("boosts products to the start, and keeps their order", async () => {
    expect(await searchWith({ boost: [tag("new")] })).toEqual([2, 4, 3, 1, 6]);
    expect(await searchWith({ boost: [tag("new"), products(6)] })).toEqual([2, 6, 4, 3, 1]);
    expect(await listWith({ boost: [tag("new")] })).toEqual([5, 4, 2, 7, 6, 3, 1]);
  });

  it("buries products at the end, and keeps their order", async () => {
    expect(await searchWith({ bury: [products(3), tag("new")] })).toEqual([1, 6, 3, 2, 4]);
    expect(await listWith({ bury: [tag("sale")] })).toEqual([6, 5, 4, 2, 1, 7, 3]);
  });

  it("hides products", async () => {
    expect(await searchWith({ hide: [products(3), tag("new")] })).toEqual([1, 6]);
    expect(await listWith({ hide: [tag("new")] })).toEqual([7, 6, 3, 1]);
  });

  it("selects products by each kind of filter", async () => {
    for (const [filter, value, found] of [
      ["vendor", "Marlow", [1, 2]],
      ["type", "Top", [1, 2]],
      ["option.Color", "Blue", [2, 6, 4]],
      ["available", "false", [6]],
      ["available", "true", [3, 1, 2, 4]],
    ] as const) {
      const rest = SHIRTS.filter((id) => !(found as readonly number[]).includes(id));
      const boosted = await searchWith({ boost: [{ filter, values: [value] }] });
      expect(boosted, filter).toEqual([...found, ...rest]);
    }
  });
});

describe("a conflict", () => {
  const all = [tag("new")];
  it("lets the strongest action win: hide, pin, bury, boost", async () => {
    const pin = [product(4)];
    expect(await searchWith({ boost: all, bury: all })).toEqual([3, 1, 6, 2, 4]);
    expect(await searchWith({ boost: all, bury: all, pin })).toEqual([4, 3, 1, 6, 2]);
    expect(await searchWith({ boost: all, bury: all, pin, hide: all })).toEqual([3, 1, 6]);
  });

  it("gives the same result for each order of the rules, except for pinned products", async () => {
    const rules: Rule[] = [
      { queries: ["shirt"], boost: all, pin: [product(6)] },
      { queries: ["shirt"], bury: [products(4)], pin: [product(1), product(6)] },
      { queries: ["shirt"], hide: [products(3)] },
    ];
    const parameters = { q: "shirt" };
    expect(await orderWith(rules, "search", parameters)).toEqual([6, 1, 2, 4]);
    expect(await orderWith(rules.toReversed(), "search", parameters)).toEqual([1, 6, 2, 4]);
  });

  it("keeps the order of the shopper by price, with the products of the rules", async () => {
    const rule = { pin: [product(5)], boost: all, hide: [products(1)] };
    expect(await searchWith(rule, { sort: "price_asc" })).toEqual([4, 5, 3, 2, 6]);
    expect(await listWith(rule, { sort: "price_desc" })).toEqual([6, 2, 3, 5, 4, 7]);
  });

  it("agrees with a simple model for random rules", { timeout: 60_000 }, async () => {
    let seed = 348;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const some = <T>(values: T[]) => values.filter(() => random(3) === 0);
    const tags = ["new", "old", "sale"];
    const matches = (target: Target, id: number) =>
      "products" in target
        ? target.products.includes(product(id))
        : PRODUCTS[id - 1]?.tags?.some((one) => target.values.includes(one));
    const all = PRODUCTS.map(({ id }) => id);
    for (let round = 0; round < 60; round++) {
      const targets = (): Target[] => {
        const [ids, values] = [some(all), some(tags)];
        return [
          ...(ids.length ? [products(...ids)] : []),
          ...(values.length ? [tag(...values)] : []),
        ];
      };
      const rules = Array.from({ length: 1 + random(3) }, () => ({
        queries: ["shirt"],
        collections: [collection],
        pin: some(all)
          .toSorted(() => random(3) - 1)
          .map(product),
        ...(random(3) === 0 && { hide: targets() }),
        boost: targets(),
        bury: targets(),
      })).map((rule) => (rule.pin.length ? rule : { ...rule, pin: [product(1)] }));
      const isIn = (action: "hide" | "boost" | "bury", id: number) =>
        rules.some((rule) => (rule[action] ?? []).some((target) => matches(target, id)));
      const pins = [...new Set(rules.flatMap(({ pin }) => pin))].map((id) =>
        Number(id.split("/").pop()),
      );
      const levelOf = (id: number) => {
        if (pins.includes(id)) return pins.indexOf(id) - 100;
        if (isIn("bury", id)) return 2;
        return isIn("boost", id) ? 0 : 1;
      };
      await saveDraft(rules);
      for (const [path, usual] of [
        ["search", SHIRTS],
        [COLLECTION, IN_COLLECTION],
      ] as const) {
        const expected = [...new Set([...usual, ...pins])]
          .filter((id) => id !== 8 && !isIn("hide", id))
          .toSorted((a, b) => levelOf(a) - levelOf(b));
        const parameters = path === "search" ? { q: "shirt" } : {};
        const all = await withDraft(path, { ...parameters, count: ["vendor", "option.Color"] });
        expect(idsOf(all), JSON.stringify(rules)).toEqual(expected);
        expect(all.total).toBe(expected.length);
        // The counts are for the same products.
        for (const { filter, values = [] } of all.filters ?? []) {
          for (const { value, count } of values) {
            const own = expected.filter((id) =>
              filter === "filter.vendor"
                ? PRODUCTS[id - 1]?.vendor === value
                : value === (id % 2 ? "Red" : "Blue"),
            );
            expect(count, `${filter} ${value} ${JSON.stringify(rules)}`).toBe(own.length);
          }
        }
        const pages: number[] = [];
        for (let page = 1; page <= 3; page++) {
          const next = await withDraft(path, { ...parameters, page: String(page), limit: "3" });
          expect(next.total).toBe(expected.length);
          pages.push(...idsOf(next));
        }
        expect(pages).toEqual(expected);
      }
    }
  });
});

it("operates with the largest rules that a merchant can save", { timeout: 60_000 }, async () => {
  const many = (length: number, name: string) =>
    Array.from({ length }, (_, index) => `${name}-${index}`);
  const last = { products: [product(1)] };
  for (const [action, order] of [
    ["hide", [3, 2, 6, 4]],
    ["boost", [1, 3, 2, 6, 4]],
    ["bury", [3, 2, 6, 4, 1]],
  ] as const) {
    for (const toPart of [
      (name: string) => ({ products: [name] }),
      // Each metafield is a different field of the engine.
      (name: string) => ({ filter: `metafield.${name}`, values: many(9, name) }),
    ] as ((name: string) => object)[]) {
      const rules = many(5, action).map((rule) => ({
        queries: ["shirt"],
        collections: [collection],
        pin: many(50, `pin-${rule}`),
        [action]: [...many(49, rule).map(toPart), last],
      }));
      expect(await orderWith(rules, "search", { q: "shirt" }), action).toEqual(order);
      const moved = (usual: number[]) => {
        const others = usual.filter((id) => id !== 1);
        return { hide: others, boost: [1, ...others], bury: [...others, 1] }[action];
      };
      expect(idsOf(await withDraft(COLLECTION)), action).toEqual(moved(IN_COLLECTION));
      const completed = idsOf(await withDraft("autocomplete", { q: "shirt" }));
      expect(completed, action).toEqual(
        moved(idsOf(await shop.get("autocomplete", { q: "shirt" }))),
      );
    }
  }
});

describe("the text of a rule", () => {
  it("is equal with different capital letters, accents, spaces, signs and hyphens", async () => {
    await saveDraft([
      { queries: ["  Linen SHIRT ", "Tee-Shirt", "Été"], pin: [product(7)] },
      { queries: ["★", "Men's shirt", "Smørrebrød"], pin: [product(6)] },
    ]);
    for (const [q, pinned] of [
      ["linen shirt", 7],
      ["LINEN  shirt!", 7],
      ["teeshirt", 7],
      ["tee-shirt", 7],
      ["ete", 7],
      ["★", 6],
      ["linen,shirt", 7],
      // A telephone writes the second sign.
      ["men's shirt", 6],
      ["men’s shirt", 6],
      ["men‘s shirt", 6],
      ["smorrebrod", 6],
      ["shirt", undefined],
      ["linen", undefined],
      ["linen shirt red", undefined],
      ["shirt linen", undefined],
      ["☆", undefined],
    ] as const) {
      const [first] = idsOf(await withDraft("search", { q }));
      expect(first === 6 || first === 7 ? first : undefined, q).toBe(pinned);
    }
    // A search without a text has no rule.
    expect((await withDraft("search")).total).toBe(7);
  });

  it("also operates when no product has the words", async () => {
    // A pinned product never removes the products that the shopper gets without the rule.
    await saveDraft([{ queries: ["blet", "couch"], pin: [product(7)] }]);
    expect(idsOf(await shop.get("search", { q: "blet" }))).toEqual([5]);
    expect(idsOf(await withDraft("search", { q: "blet" }))).toEqual([7, 5]);
    expect(idsOf(await withDraft("search", { q: "couch" }))).toEqual([7]);
    // The rule for the correct word is not for the word with an error.
    await saveDraft([{ queries: ["belt"], hide: [products(5)] }]);
    expect(idsOf(await withDraft("search", { q: "blet" }))).toEqual([5]);
    await saveDraft([{ queries: ["blet"], bury: [products(5)] }]);
    expect(idsOf(await withDraft("search", { q: "blet" }))).toEqual([5]);
  });

  it("also operates while the shopper writes", async () => {
    const rule = { queries: ["shirt"], pin: [product(4)], hide: [products(3)] };
    expect(await orderWith([rule], "search", { q: "shirt" })).toEqual([4, 1, 2, 6]);
    const complete = async (q: string) => idsOf(await withDraft("autocomplete", { q }));
    expect(await complete("shirt")).toEqual([4, 1, 2, 6]);
    expect(await complete("shir")).toContain(3);
  });
});

describe("the draft and the versions", () => {
  const rule = (...ids: number[]): Rule => ({ queries: ["shirt"], pin: ids.map(product) });
  const shoppersGet = async () => idsOf(await shop.get("search", { q: "shirt" }));

  it("starts without rules", async () => {
    expect(await readDraft(other)).toEqual({ version: 0, published: false, rules: [] });
    expect(await (await other.send("GET", "rules/versions")).json()).toEqual({ versions: [] });
    expect((await other.send("POST", "rules/publish", { version: 0 })).status).toBe(409);
  });

  it("shows a draft only to the merchant, and a published version to all shoppers", async () => {
    const draft = await saveDraft([{ name: "Best", ...rule(4) }]);
    expect(draft).toMatchObject({ published: false, rules: [{ name: "Best", ...rule(4) }] });
    expect(await readDraft()).toEqual(draft);
    // The admin page has no key.
    const read = await server.asMerchant(shop.domain, "/v1/rules/draft");
    expect(await read.json()).toEqual(draft);
    expect(await shoppersGet()).toEqual(SHIRTS);

    expect((await publish(draft.version)).status).toBe(200);
    expect(await readDraft()).toEqual({ ...draft, published: true });
    await expect.poll(shoppersGet, IN_TIME).toEqual([4, 3, 1, 2, 6]);

    // A new draft does not change the published version.
    const next = await saveDraft([rule(6)]);
    expect(next.version).toBeGreaterThan(draft.version);
    expect(idsOf(await withDraft("search", { q: "shirt" }))).toEqual([6, 3, 1, 2, 4]);
    expect(await shoppersGet()).toEqual([4, 3, 1, 2, 6]);
    expect((await publish(next.version)).status).toBe(200);
    await expect.poll(shoppersGet, IN_TIME).toEqual([6, 3, 1, 2, 4]);
  });

  it("lists the published versions, and can bring an old one back", async () => {
    await saveDraft([rule(1)]);
    const listed = async () => {
      const response = await shop.send("GET", "rules/versions");
      return ((await response.json()) as { versions: { version: number; publishedAt: string }[] })
        .versions;
    };
    const versions = await listed();
    // The last one is first. A draft is not a version.
    expect(versions).toHaveLength(2);
    const [live, old] = versions as [(typeof versions)[0], (typeof versions)[0]];
    expect(live.version).toBeGreaterThan(old.version);
    expect(Date.parse(live.publishedAt)).toBeGreaterThan(Date.parse(old.publishedAt));

    const read = await shop.send("GET", `rules/versions/${old.version}`);
    const content = (await read.json()) as { rules: Rule[] };
    expect(content).toEqual({ ...old, rules: [{ name: "Best", ...rule(4) }] });
    const restored = await saveDraft(content.rules);
    expect((await publish(restored.version)).status).toBe(200);
    await expect.poll(shoppersGet, IN_TIME).toEqual([4, 3, 1, 2, 6]);
    // The history stays.
    expect((await listed()).map(({ version }) => version)).toEqual([
      restored.version,
      live.version,
      old.version,
    ]);
    for (const missing of ["999", "0", restored.version + 1]) {
      expect((await shop.send("GET", `rules/versions/${missing}`)).status).toBe(404);
    }
  });

  it("publishes only the draft that the merchant saw", async () => {
    const seen = await saveDraft([rule(1)]);
    const newer = await saveDraft([rule(2)], seen.version);
    expect((await publish(seen.version)).status).toBe(409);
    // An old published version needs a new draft.
    const versions = await shop.send("GET", "rules/versions");
    const [live] = ((await versions.json()) as { versions: { version: number }[] }).versions;
    expect((await publish(live?.version ?? 0)).status).toBe(409);
    // A second person started from the same draft.
    const late = await shop.send("PUT", "rules/draft", { rules: [], basedOn: seen.version });
    expect(late.status).toBe(409);
    expect(await readDraft()).toEqual(newer);

    // A client can send the same request again after a lost answer.
    const answers = [await publish(newer.version), await publish(newer.version)];
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(answers.map((answer) => answer.json()));
    expect(second).toEqual(first);
    await expect.poll(shoppersGet, IN_TIME).toEqual([2, 3, 1, 6, 4]);
  });

  it("gives each save its own version when two people save at the same time", async () => {
    const saves = await Promise.all([1, 2, 3, 4, 5, 6].map((id) => saveDraft([rule(id)])));
    const versions = saves.map(({ version }) => version);
    expect(new Set(versions).size).toBe(saves.length);
    const last = saves.find(({ version }) => version === Math.max(...versions));
    expect(await readDraft()).toEqual(last);
  });

  it("keeps the rules of each store apart", async () => {
    expect(await readDraft(other)).toEqual({ version: 0, published: false, rules: [] });
    expect(idsOf(await other.get("search", { q: "shirt" }))).toEqual(SHIRTS);
  });

  it("removes all rules", async () => {
    const { version } = await saveDraft([]);
    expect((await publish(version)).status).toBe(200);
    await expect.poll(shoppersGet, IN_TIME).toEqual(SHIRTS);
  });
});

it("accepts many rules for two texts that are the same word only in German", async () => {
  const rule = (text: string, id: number): Rule => ({ queries: [text], pin: [product(id)] });
  await saveDraft([
    ...["shirt", "shirt", "shirt"].map((text) => rule(text, 4)),
    ...[6, 6, 5, 7].map((id) => rule("shirter", id)),
  ]);
  for (const locale of ["en", "de"]) {
    // The rules of the exact text come first. A search cannot use all 7.
    const results = await withDraft("search", { q: "shirt", locale });
    expect(idsOf(results)[0], locale).toBe(4);
    // Of the others, only the first two operate.
    expect(idsOf(results), locale).not.toEqual(expect.arrayContaining([5]));
    expect(idsOf(results), locale).not.toEqual(expect.arrayContaining([7]));
    expect(idsOf(await withDraft("search", { q: "shirter", locale }))[0], locale).toBe(6);
  }
});

describe("a refusal", () => {
  it("lets only a merchant or a secret key read and change the rules", async () => {
    const before = await readDraft();
    for (const [key, status] of [
      [shop.publicKey, 403],
      ["sk_wrong", 401],
      ["", 401],
    ] as const) {
      for (const [method, path, body] of [
        ["GET", "rules/draft"],
        ["PUT", "rules/draft", { rules: [] }],
        ["POST", "rules/publish", { version: before.version }],
        ["GET", "rules/versions"],
        ["GET", "rules/versions/1"],
      ] as const) {
        const response = await shop.send(method, path, body, key);
        expect(response.status, `${method} ${path} ${key}`).toBe(status);
      }
    }
    expect(await readDraft()).toEqual(before);
  });

  it("does not show a draft to a shopper", async () => {
    for (const path of ["search", "autocomplete", COLLECTION]) {
      const q: Parameters = path === COLLECTION ? {} : { q: "shirt" };
      expect((await shop.search(path, { ...q, rules: "draft" })).status, path).toBe(403);
      const wrong = await shop.search(path, { ...q, rules: "old" }, shop.secretKey);
      expect(wrong.status, path).toBe(400);
    }
  });

  it("refuses rules that cannot operate, and keeps the old ones", async () => {
    const before = await readDraft();
    const good: Rule = { queries: ["shirt"], pin: [product(1)] };
    const many = (length: number) => Array.from({ length }, (_, index) => `Name ${index}`);
    for (const rules of [
      undefined,
      "shirt",
      [{ pin: [product(1)] }],
      [{ queries: [], collections: [], pin: [product(1)] }],
      [{ queries: ["shirt"] }],
      [{ queries: ["shirt"], pin: [], boost: [] }],
      [{ ...good, queries: [" "] }],
      [{ ...good, queries: ["x".repeat(201)] }],
      [{ ...good, queries: many(51) }],
      [{ ...good, pin: many(51) }],
      [{ ...good, pin: [product(1), product(1)] }],
      [{ ...good, pin: [""] }],
      [{ ...good, pin: ["\ud800"] }],
      [{ ...good, boost: [{}] }],
      [{ ...good, boost: [{ products: [] }] }],
      [{ ...good, boost: [{ products: ["1"], filter: "tag", values: ["new"] }] }],
      [{ ...good, boost: [{ filter: "tag" }] }],
      [{ ...good, boost: [{ filter: "tag", values: [] }] }],
      [{ ...good, boost: [{ filter: "colour", values: ["Red"] }] }],
      [{ ...good, boost: [{ filter: "price", values: ["10"] }] }],
      [{ ...good, boost: [{ filter: "number.custom.weight", values: ["10"] }] }],
      [{ ...good, boost: [{ filter: "available", values: ["yes"] }] }],
      [{ ...good, bury: [{ filter: "tag", values: many(501) }] }],
      [{ ...good, bury: Array(51).fill({ products: ["1"] }) }],
      [
        {
          ...good,
          hide: Array(26).fill({ products: ["1"] }),
          boost: Array(25).fill({ products: ["1"] }),
        },
      ],
      [{ ...good, hide: Array(300_000).fill({}) }],
      [{ ...good, hide: [{ products: Array(300_000).fill(1) }] }],
      [{ ...good, unpin: [product(1)] }],
      // Two forms of one text.
      Array.from({ length: 6 }, (_, index) => ({
        ...good,
        queries: [index % 2 ? "Shirt" : "shirt"],
      })),
      Array.from({ length: 6 }, () => ({ ...good, queries: undefined, collections: [collection] })),
      many(1001).map((name) => ({ ...good, queries: [name] })),
    ]) {
      const response = await shop.send("PUT", "rules/draft", { rules });
      expect(response.status, JSON.stringify(rules)?.slice(0, 200)).toBe(400);
      expect(await response.json()).toEqual({ error: expect.stringMatching(/./) });
    }
    for (const body of [{}, { version: "1" }, { version: -1 }, { version: 1.5 }]) {
      expect((await shop.send("POST", "rules/publish", body)).status).toBe(400);
    }
    // The answer names some of the 150,000 faults, and is not larger than the request.
    const wrong = { queries: Array(50).fill(1), collections: Array(50).fill(1) };
    const manyFaults = { rules: Array(1000).fill({ ...wrong, pin: Array(50).fill(1) }) };
    const refused = await shop.send("PUT", "rules/draft", manyFaults);
    expect(refused.status).toBe(400);
    const { error } = (await refused.json()) as { error: string };
    expect(error).toContain("rules.0.queries.0");
    expect(error.length).toBeLessThan(50_000);
    // One entry can also have too many faults.
    for (const part of ["rules", "synonyms", "redirects"]) {
      const body = { rules: [], [part]: [{ queries: Array(100_000).fill(1) }] };
      const response = await shop.send("PUT", "rules/draft", body);
      expect(response.status).toBe(400);
      expect((await response.text()).length).toBeLessThan(1000);
    }
    const large = { rules: [{ ...good, name: "x".repeat(2_000_000) }] };
    expect((await shop.send("PUT", "rules/draft", large)).status).toBe(413);
    expect(await readDraft()).toEqual(before);
  });
});

/** The preparation of these rules needs about 0.1 seconds. */
const LARGE: Rule[] = Array.from({ length: 1000 }, (_, rule) => ({
  queries: Array.from({ length: 4 }, (_, text) =>
    [...String(10_000 + rule * 4 + text), ..."abcdefghijklmnopqrstuvwxyz".repeat(4)]
      .slice(0, 100)
      .join(" "),
  ),
  pin: ["1"],
}));

it("prepares a new draft one time for many previews at the same time", async () => {
  await saveDraft([...LARGE.slice(1), { queries: ["shirt"], pin: [product(4)] }]);
  const started = performance.now();
  const all = await Promise.all(
    Array.from({ length: 40 }, () => withDraft("search", { q: "shirt" })),
  );
  // One preparation for each preview needs 4 seconds or more. A busy computer of CI needed 2.1.
  expect(performance.now() - started).toBeLessThan(3000);
  for (const results of all) expect(idsOf(results)[0]).toBe(4);

  // A preview after a change must never show the draft from before.
  for (const id of [1, 2, 6, 3]) {
    const old = withDraft("search", { q: "shirt" });
    await saveDraft([{ queries: ["shirt"], pin: [product(id)] }]);
    expect(idsOf(await withDraft("search", { q: "shirt" }))[0]).toBe(id);
    await old;
  }
});

// The last test, because it changes the drafts of both stores.
it("does not let many large changes stop the small ones or a different store", {
  timeout: 60_000,
}, async () => {
  const body = JSON.stringify({ rules: LARGE });
  /** Without the second try of `shop.send`. */
  const sendLarge = async ({ secretKey }: Shop) => {
    const response = await fetch(`${server.url}/v1/rules/draft`, {
      method: "PUT",
      headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
      body,
    });
    const retryAfter = Number(response.headers.get("retry-after"));
    const { error } = (await response.json()) as { error?: string };
    return { status: response.status, retryAfter, error };
  };

  // The store has one turn, so the last ones wait for too long.
  let isEnd = false;
  const all = Promise.all(Array.from({ length: 80 }, () => sendLarge(shop))).finally(() => {
    isEnd = true;
  });
  expect(await sendLarge(other)).toMatchObject({ status: 200 });
  const small = await shop.send(
    "POST",
    `preview/search?${new URLSearchParams({ q: "shirt", locale: "en", market: gid("Market", 1) })}`,
    {
      rules: [],
    },
  );
  expect(small.status, await small.text()).toBe(200);
  expect(isEnd, "the large changes still wait").toBe(false);

  const answers = await all;
  // When the memory for the bodies is full, the server refuses the one that started first. The number
  // of good answers depends on the speed of the computer, because each one waits 5 seconds at most.
  expect(answers.some(({ status }) => status === 200)).toBe(true);
  const refused = answers.filter(({ status }) => status !== 200);
  expect(refused).not.toHaveLength(0);
  for (const answer of refused) {
    expect(answer).toMatchObject({
      status: 429,
      error: "Too many large requests at the same time",
    });
    expect(answer.retryAfter).toBeGreaterThan(0);
  }
});
