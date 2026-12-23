import { expect, it, vi } from "vitest";
import { execute, executeBulk } from "../../../tests/acceptance/shopify-graphql.ts";
import { gid, type TestStore, toRoot } from "../../../tests/acceptance/shopify-store.ts";
import { type Graphql, refusedQuery } from "./api.ts";
import { type Group, readGroups } from "./bulk.ts";
import { collectionsQuery, productsQuery, toCollection, toProduct } from "./items.ts";
import { type Plan, readPlan } from "./plan.ts";
import { readItem } from "./read-item.ts";

// The pauses take no time.
vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));

const german = (name: string) => ({ de: { name } });
const store: TestStore = {
  locales: ["en", "de"].map((locale) => ({ locale, published: true })),
  markets: [
    { id: 1, countries: ["GB"], currency: "GBP", rate: 1 },
    { id: 2, countries: ["DE"], currency: "EUR", rate: 2 },
  ],
  definitions: [{ key: "custom.fabric", type: "single_line_text_field", isPublic: true }],
  products: [
    {
      id: 1,
      title: "Shirt",
      description: "Soft",
      vendor: "Example",
      tags: ["new"],
      images: 260,
      notIn: [2],
      option: { name: "Color", translations: german("Farbe") },
      variants: Array.from({ length: 510 }, (_, i) => ({
        value: `Red ${i}`,
        price: i + 1,
        compareAt: 1000,
        translations: german(`Rot ${i}`),
      })),
      metafields: { "custom.fabric": { value: "Wool", translations: { de: { value: "Wolle" } } } },
      translations: { de: { title: "Hemd" } },
    },
    { id: 2, title: "Hat" },
  ],
  collections: [{ id: 1, title: "All", productIds: [2, 1] }],
};
const graphqlOf =
  (store: TestStore): Graphql =>
  (query, variables = {}) =>
    execute(query, variables, toRoot(store)) as Promise<never>;
const graphql = graphqlOf(store);
const plan = await readPlan(graphql, () => {});

/** What the import reads. */
async function readBulk(query: string) {
  const lines = [...executeBulk(query, true, toRoot(store))];
  const file = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  async function* download() {
    yield Buffer.from(file);
  }
  const groups: Group[] = [];
  for await (const group of readGroups(download(), 0)) groups.push(group);
  return groups;
}

const numberOf = async (graphql: Graphql, plan: Plan, connection: string) => {
  const item = await readItem(graphql, plan, gid("Product", 1));
  return item?.children.filter(({ id }) => id.includes(connection)).length;
};

it("gives the same product and collection as the import, with all pages", async () => {
  const [bulkProduct] = await readBulk(productsQuery(plan));
  const [bulkCollection] = await readBulk(collectionsQuery(plan));
  const product = await readItem(graphql, plan, gid("Product", 1));
  const collection = await readItem(graphql, plan, gid("Collection", 1));
  if (!bulkProduct || !bulkCollection || !product || !collection) throw new Error("Nothing found");

  expect(toProduct(product, plan)).toEqual(toProduct(bulkProduct, plan));
  expect(toProduct(product, plan)).toMatchObject({
    title: { en: "Shirt", de: "Hemd" },
    variants: { length: 510 },
    images: { length: 260 },
  });
  expect(toCollection(collection, plan)).toEqual(toCollection(bulkCollection, plan));
  expect(toCollection(collection, plan)?.productIds).toHaveLength(2);
});

it("uses smaller pages when Shopify refuses the cost, and gives the refusal of the smallest", async () => {
  const limited =
    (max: number): Graphql =>
    (query, variables) =>
      Number(variables?.first) > max
        ? Promise.reject(refusedQuery(["MAX_COST_EXCEEDED"]))
        : graphql(query, variables);
  expect(await numberOf(limited(50), plan, "ProductVariant")).toBe(510);
  expect(await numberOf(limited(10), plan, "MediaImage")).toBe(260);
  await expect(numberOf(limited(9), plan, "MediaImage")).rejects.toThrow("MAX_COST_EXCEEDED");
});

it("gives nothing for an item that Shopify deletes before or during the read", async () => {
  expect(await readItem(graphql, plan, gid("Product", 3))).toBeUndefined();
  expect(await readItem(graphql, plan, gid("Collection", 3))).toBeUndefined();
  const empty = graphqlOf({ ...store, products: [] });
  const deleting: Graphql = (query, variables) =>
    (variables?.after ? empty : graphql)(query, variables);
  expect(await readItem(deleting, plan, gid("Product", 1))).toBeUndefined();
});

it("asks again only for the refused page, and stops after some time", async () => {
  let queries = 0;
  let refused = [2, 3];
  const busy: Graphql = (query, variables) =>
    refused.includes(++queries)
      ? Promise.reject(refusedQuery(["THROTTLED"]))
      : graphql(query, variables);
  expect(await numberOf(busy, plan, "ProductVariant")).toBe(510);
  const pages = 4;
  expect(queries).toBe(pages + refused.length);

  queries = 0;
  refused = Array.from({ length: 100 }, (_, index) => index + 2);
  await expect(numberOf(busy, plan, "ProductVariant")).rejects.toThrow("THROTTLED");
  expect(queries, "one page, and 11 tries for the second one").toBe(12);

  // After a refusal of the first page, the server can read a different shop.
  queries = 0;
  refused = [1];
  await expect(numberOf(busy, plan, "ProductVariant")).rejects.toThrow("THROTTLED");
  expect(queries).toBe(1);
});

it("refuses a collection when Shopify does not give all of its products", async () => {
  const productIds = Array.from({ length: 25_100 }, (_, index) => index + 1);
  const large = graphqlOf({
    ...store,
    products: productIds.map((id) => ({ id, title: "Hat" })),
    collections: [{ id: 1, title: "All", productIds }],
  });
  const id = gid("Collection", 1);
  expect((await readItem(large, plan, id))?.children).toHaveLength(25_100);
  const limited: Graphql = async <T>(query: string, variables: Record<string, unknown> = {}) => {
    const answer = await large<{ item: { products: { pageInfo: object } } }>(query, variables);
    const isLast = Number(variables.after) >= 24_750;
    if (isLast) answer.item.products.pageInfo = { hasNextPage: false, endCursor: null };
    return answer as T;
  };
  await expect(readItem(limited, plan, id)).rejects.toThrow("only 25000 products");
});
