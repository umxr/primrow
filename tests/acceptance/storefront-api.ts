/**
 * A small part of the Shopify Storefront API. It examines each query with the schema that Hydrogen
 * contains, so a field that Shopify does not have is an error here too.
 */
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buildClientSchema, graphql, type IntrospectionQuery } from "graphql";
import { gid, type TestProduct, type TestStore } from "./shopify-store.ts";

const SCHEMA = new URL(
  "../../examples/hydrogen/node_modules/@shopify/hydrogen/dist/storefront.schema.json",
  import.meta.url,
);

const listOf = (nodes: object[]) => ({
  nodes,
  edges: nodes.map((node) => ({ node, cursor: "" })),
  pageInfo: { hasNextPage: false, hasPreviousPage: false },
});

/** The products are in the order of the store, and not in the one of Primrow. */
export async function startStorefrontApi({ products, collections, markets }: TestStore) {
  const schema = buildClientSchema(
    JSON.parse(await readFile(SCHEMA, "utf8")) as IntrospectionQuery,
  );

  /** Without a country in the query, Shopify gives the prices of the primary market. */
  function rootFor(country: unknown) {
    const market = markets.find(({ countries }) => countries.includes(String(country)));
    const { currency, rate } = market ?? { currency: "USD", rate: 100 };
    const toProduct = ({ id, title, description = "", vendor = "", variants }: TestProduct) => {
      const amounts = (variants ?? [{ price: 10 }]).map(({ price }) => price * rate);
      const money = (amount: number) => ({ amount: amount.toFixed(1), currencyCode: currency });
      return {
        __typename: "Product",
        id: gid("Product", id),
        handle: `product-${id}`,
        title,
        description,
        vendor,
        availableForSale: true,
        featuredImage: null,
        priceRange: {
          minVariantPrice: money(Math.min(...amounts)),
          maxVariantPrice: money(Math.max(...amounts)),
        },
      };
    };
    const all = products.map(toProduct);
    const allCollections = collections.map(({ id, title, productIds }) => ({
      __typename: "Collection",
      id: gid("Collection", id),
      handle: `collection-${id}`,
      title,
      description: "",
      products: ({ first }: { first: number }) =>
        listOf(
          productIds
            .flatMap((id) => all.find((item) => item.id === gid("Product", id)) ?? [])
            .slice(0, first),
        ),
    }));
    const byHandle =
      <T extends { handle: string }>(items: T[]) =>
      ({ handle }: { handle: string }) =>
        items.find((item) => item.handle === handle) ?? null;
    return {
      product: byHandle(all),
      collection: byHandle(allCollections),
      collections: () => listOf(allCollections),
      products: ({ first }: { first: number }) => listOf(all.slice(0, first)),
      search: ({ query, first }: { query: string; first: number }) =>
        listOf(
          all
            .filter(({ title }) => title.toLowerCase().includes(query.toLowerCase()))
            .slice(0, first),
        ),
    };
  }

  /** The languages of the queries. */
  const languages = new Set<unknown>();
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const { query, variables = {} } = JSON.parse(text || "{}");
    const isInContext = /@inContext\([^)]*country:\s*\$country/.test(query);
    languages.add(variables.language);
    const answer = await graphql({
      schema,
      source: String(query),
      variableValues: variables,
      rootValue: rootFor(isInContext ? variables.country : undefined),
    });
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(answer));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    languages,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
