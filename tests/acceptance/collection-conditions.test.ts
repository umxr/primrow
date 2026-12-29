// A rule puts the products of a collection first or last, or hides them, in a different list.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Results, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestCollection, type TestProduct, type TestStore } from "./shopify-store.ts";

/** The limit for a change on Shopify and for a publication. */
const IN_TIME = { timeout: 10_000, interval: 200 };
const FIRST_INDEX = { timeout: 60_000, interval: 200 };
const collection = (id: number) => gid("Collection", id);
const product = (id: number) => gid("Product", id);
const pathOf = (id: number) => `collections/${encodeURIComponent(collection(id))}/products`;
/** The products of these collections. */
const inside = (...ids: (number | string)[]) => ({
  filter: "collection",
  values: ids.map((id) => (typeof id === "number" ? collection(id) : id)),
});
const idsOf = ({ products }: Results) => products.map(({ id }) => Number(id.split("/").pop()));

const [SALE, NEW, HATS, EMPTY] = [1, 2, 3, 4];
/** Only a different store has this collection. */
const FOREIGN = 50;
const IN_SALE = [1, 2, 3, 4, 5];
const PRODUCTS: TestProduct[] = [1, 2, 3, 4, 5, 6].map((id) => ({
  id,
  title: "Shirt",
  tags: id === 1 ? ["old"] : [],
}));

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shop: Tools;
let shops = 0;

type Tools = Awaited<ReturnType<typeof newShop>>;

async function newShop(collections: TestCollection[]) {
  const store: TestStore = {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: PRODUCTS,
    collections,
  };
  const domain = `conditions-${++shops}.myshopify.com`;
  const own: Shop = await installShop(server, shopify, domain, store);
  for (const { id, productIds } of collections) {
    // The places in the collections come into the index after the products.
    const total = async () => (await own.get(pathOf(id))).total;
    await vi.waitFor(async () => expect(await total()).toBe(productIds.length), FIRST_INDEX);
  }

  async function save(...rules: object[]) {
    const saved = await own.send("PUT", "rules/draft", { rules });
    expect(saved.status, await saved.clone().text()).toBe(200);
    return ((await saved.json()) as { version: number }).version;
  }
  async function publish(...rules: object[]) {
    const version = await save(...rules);
    expect((await own.send("POST", "rules/publish", { version })).status).toBe(200);
  }
  const withDraft = async (path: string, parameters: Parameters = {}) => {
    const results = await own.get(path, { ...parameters, rules: "draft" }, own.secretKey);
    return idsOf(results);
  };
  /** Changes the collection on Shopify, and does not tell Primrow. */
  function setCollection(id: number, productIds?: number[]) {
    const { store } = own.source;
    own.source.store = {
      ...store,
      collections: store.collections.flatMap((old) => {
        if (old.id !== id) return [old];
        return productIds ? [{ ...old, productIds, updatedAt: new Date() }] : [];
      }),
    };
  }
  async function tell(topic: string, id: number) {
    const payload = { id, updated_at: new Date().toISOString() };
    expect((await server.sendWebhook(domain, topic, payload)).status).toBe(200);
  }
  return { ...own, save, publish, withDraft, setCollection, tell };
}

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
  [shop] = await Promise.all([
    newShop([
      { id: SALE, title: "Sale", productIds: IN_SALE },
      { id: NEW, title: "New", productIds: [6, 4, 2] },
      { id: HATS, title: "Hats", productIds: [3] },
      { id: EMPTY, title: "Empty", productIds: [] },
    ]),
    newShop([{ id: FOREIGN, title: "Foreign", productIds: [5, 4] }]),
  ]);
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

const lists = { queries: ["shirt"], collections: [collection(SALE)] };
/** The answers for the same rule in a search, in the autocomplete and in a different collection. */
async function ordersWith(actions: object) {
  await shop.save({ ...lists, ...actions });
  return {
    search: await shop.withDraft("search", { q: "shirt" }),
    autocomplete: await shop.withDraft("autocomplete", { q: "shirt", limit: "10" }),
    sale: await shop.withDraft(pathOf(SALE)),
  };
}

describe("the products of a collection", () => {
  it("come first or last, or are not in the list", async () => {
    expect(await ordersWith({ boost: [inside(NEW)] })).toEqual({
      search: [2, 4, 6, 1, 3, 5],
      autocomplete: [2, 4, 6, 1, 3, 5],
      sale: [2, 4, 1, 3, 5],
    });
    expect(await ordersWith({ bury: [inside(NEW)] })).toEqual({
      search: [1, 3, 5, 2, 4, 6],
      autocomplete: [1, 3, 5, 2, 4, 6],
      sale: [1, 3, 5, 2, 4],
    });
    expect(await ordersWith({ hide: [inside(NEW)] })).toEqual({
      search: [1, 3, 5],
      autocomplete: [1, 3, 5],
      sale: [1, 3, 5],
    });
  });

  it("can be those of more than one collection, and operate with the other parts of a rule", async () => {
    const both = [2, 3, 4, 1, 5];
    expect((await ordersWith({ boost: [inside(NEW, HATS)] })).sale).toEqual(both);
    expect((await ordersWith({ boost: [inside(NEW), inside(HATS)] })).sale).toEqual(both);
    const mixed = {
      pin: [product(5)],
      boost: [inside(NEW)],
      bury: [inside(HATS), { filter: "tag", values: ["old"] }],
      hide: [{ products: [product(2)] }],
    };
    expect((await ordersWith(mixed)).sale).toEqual([5, 4, 1, 3]);
    // The strongest action wins: hide, pin, bury, boost.
    const conflict = { boost: [inside(NEW)], bury: [inside(NEW)], pin: [product(4)] };
    expect((await ordersWith(conflict)).sale).toEqual([4, 1, 3, 5, 2]);
    expect((await ordersWith({ ...conflict, hide: [inside(NEW)] })).sale).toEqual([1, 3, 5]);
  });

  it("have the action in the preview, and the counts are for the same products", async () => {
    await shop.save({ ...lists, boost: [inside(NEW)], hide: [inside(HATS)] });
    const query = new URLSearchParams({ locale: "en", country: "GB", count: "tag" });
    const response = await shop.send("GET", `preview/${pathOf(SALE)}?${query}`);
    const body = (await response.json()) as Omit<Results, "products"> & {
      products: { rule?: string }[];
    };
    expect(body.products.map(({ rule }) => rule)).toEqual(["boost", "boost", undefined, undefined]);
    expect(body.filters?.[0]?.values).toMatchObject([{ value: "old", count: 1 }]);
    expect(body.total).toBe(4);
  });

  it("come first only between the start and the end of a plan", async () => {
    const HOUR = 3_600_000;
    const fromNow = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
    await shop.save({
      ...lists,
      boost: [inside(NEW)],
      startsAt: fromNow(24),
      endsAt: fromNow(48),
    });
    const at = async (hours: number) => {
      const query = new URLSearchParams({ locale: "en", country: "GB", at: fromNow(hours) });
      const response = await shop.send("GET", `preview/${pathOf(SALE)}?${query}`);
      return idsOf((await response.json()) as Results);
    };
    expect(await at(1)).toEqual(IN_SALE);
    expect(await at(36)).toEqual([2, 4, 1, 3, 5]);
    expect(await at(49)).toEqual(IN_SALE);
  });
});

it("never gives an error for a collection that has no products or that is not in the store", async () => {
  const usual = [1, 2, 3, 4, 5, 6];
  for (const id of [EMPTY, 99, FOREIGN, "no ID", 'a"b\\c*', "x".repeat(200)]) {
    for (const action of ["boost", "bury", "hide"]) {
      const orders = await ordersWith({ [action]: [inside(id)] });
      expect(orders, `${action} ${id}`).toEqual({
        search: usual,
        autocomplete: usual,
        sale: IN_SALE,
      });
    }
  }
  // The other collections of the same part still operate.
  expect((await ordersWith({ boost: [inside(99, HATS)] })).sale).toEqual([3, 1, 2, 4, 5]);
});

describe("a refusal", () => {
  it("tells what is wrong with the collections of a rule", async () => {
    for (const values of [[], [""], ["x".repeat(201)], ["\ud800"], [1]]) {
      const rules = [{ ...lists, boost: [{ filter: "collection", values }] }];
      const response = await shop.send("PUT", "rules/draft", { rules });
      expect(response.status, JSON.stringify(values).slice(0, 50)).toBe(400);
    }
    const many = (length: number) => Array.from({ length }, (_, id) => 1000 + id);
    const rule = { ...lists, boost: [inside(...many(26))], hide: [inside(...many(25))] };
    const refused = await shop.send("PUT", "rules/draft", { rules: [rule] });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("50 collections");
  });

  it("stays for a shopper, because a collection is a list and no filter of a list", async () => {
    for (const wrong of [{ "filter.collection": collection(NEW) }, { count: "collection" }]) {
      const parameters = wrong as unknown as Parameters;
      expect((await shop.search("search", parameters)).status).toBe(400);
    }
    const draft = { rules: [], filters: [{ name: "collection" }] };
    expect((await shop.send("PUT", "rules/draft", draft)).status).toBe(400);
  });
});

it("operates with the largest rules that a merchant can save", async () => {
  const rules = Array.from({ length: 5 }, (_, rule) => ({
    ...lists,
    pin: Array.from({ length: 50 }, (_, id) => `pin-${rule}-${id}`),
    boost: [
      inside(NEW, ...Array.from({ length: 49 }, (_, id) => 1000 + rule * 50 + id)),
      ...Array.from({ length: 49 }, (_, id) => ({
        filter: `metafield.${rule}-${id}`,
        values: ["1"],
      })),
    ],
  }));
  await shop.save(...rules);
  expect(await shop.withDraft("search", { q: "shirt" })).toEqual([2, 4, 6, 1, 3, 5]);
  expect(await shop.withDraft(pathOf(SALE))).toEqual([2, 4, 1, 3, 5]);
});

it("describes the condition to a developer", async () => {
  const text = await (await fetch(`${server.url}/openapi.json`)).text();
  const { components } = JSON.parse(text) as {
    components: { schemas: Record<string, { anyOf?: { properties?: object }[] }> };
  };
  expect(JSON.stringify(components.schemas.RuleProducts)).toMatch(/collection/);
});

describe("a change on Shopify", () => {
  it("gives the rule to a product that enters, and takes it from one that leaves", {
    timeout: 60_000,
  }, async () => {
    const own = await newShop([
      { id: SALE, title: "Sale", productIds: IN_SALE },
      { id: NEW, title: "New", productIds: [4] },
    ]);
    const becomes = (sale: number[], search: number[], message: string) =>
      expect
        .poll(
          async () => [
            idsOf(await own.get(pathOf(SALE))),
            idsOf(await own.get("search", { q: "shirt" })),
          ],
          { ...IN_TIME, message },
        )
        .toEqual([sale, search]);
    await own.publish({ ...lists, boost: [inside(NEW)] });
    await becomes([4, 1, 2, 3, 5], [4, 1, 2, 3, 5, 6], "the publication");

    own.setCollection(NEW, [5, 6]);
    await own.tell("collections/update", NEW);
    await becomes([5, 1, 2, 3, 4], [5, 6, 1, 2, 3, 4], "the new members");

    own.setCollection(NEW);
    await own.tell("collections/delete", NEW);
    await becomes(IN_SALE, [1, 2, 3, 4, 5, 6], "without the collection");
  });
});
