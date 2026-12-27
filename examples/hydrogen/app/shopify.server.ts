import type { Product, SearchResults } from "@primrow/sdk";
import {
  createShopifyRequestContext,
  createStorefrontClient,
  defineShopifyI18n,
  gql,
  type StorefrontApi,
} from "@shopify/hydrogen";
import { COUNTRY } from "./market.ts";

const i18n = defineShopifyI18n({ defaultLocale: { country: COUNTRY, language: "EN" } });

const connect = (request: Request) =>
  createStorefrontClient({
    type: "public",
    requestContext: createShopifyRequestContext({ request, i18n }),
    config: {
      storeDomain: process.env.PUBLIC_STORE_DOMAIN ?? "",
      publicStorefrontToken: process.env.PUBLIC_STOREFRONT_API_TOKEN,
    },
  });

/** A page without its data is an error, and not an empty page. */
function dataOf<T>({ data, errors }: { data?: T | null; errors?: unknown }): T {
  if (errors || !data) throw new Error("Shopify refused the query");
  return data;
}
function found<T>(item: T | null | undefined): T {
  if (!item) throw new Response(null, { status: 404 });
  return item;
}

const COLLECTIONS = gql(`
  query Collections($country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    collections(first: 20) { nodes { id handle title } }
  }
`);
export const readCollections = async (request: Request) =>
  dataOf(await connect(request).graphql(COLLECTIONS)).collections.nodes;

const COLLECTION = gql(`
  query Collection($handle: String!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    collection(handle: $handle) { id title description }
  }
`);
export const readCollection = async (request: Request, handle: string) =>
  found(dataOf(await connect(request).graphql(COLLECTION, { variables: { handle } })).collection);

const PRODUCT = gql(`
  query Product($handle: String!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    product(handle: $handle) {
      title
      description
      featuredImage { url altText }
      priceRange { minVariantPrice { amount currencyCode } }
    }
  }
`);
export const readProduct = async (request: Request, handle: string) =>
  found(dataOf(await connect(request).graphql(PRODUCT, { variables: { handle } })).product);

// The next queries operate only while Primrow does not answer. They have no filters and one page.
const TILE = gql(`
  fragment Tile on Product {
    id
    handle
    title
    availableForSale
    featuredImage { url altText }
    priceRange { minVariantPrice { amount currencyCode } maxVariantPrice { amount } }
  }
`);
const PRODUCTS_OF_COLLECTION = gql(
  `
  query ProductsOfCollection($handle: String!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    collection(handle: $handle) { products(first: 24) { nodes { ...Tile } } }
  }
`,
  [TILE],
);
const SEARCH = gql(
  `
  query Search($q: String!, $country: CountryCode, $language: LanguageCode)
  @inContext(country: $country, language: $language) {
    search(query: $q, first: 24, types: PRODUCT) { nodes { __typename ...Tile } }
  }
`,
  [TILE],
);
type Tile = NonNullable<
  StorefrontApi.ResultOf<typeof PRODUCTS_OF_COLLECTION>["collection"]
>["products"]["nodes"][number];

function toResults(tiles: Tile[]): SearchResults {
  const products = tiles.map(
    ({ id, handle, title, availableForSale, featuredImage, priceRange }): Product => {
      const { minVariantPrice: min, maxVariantPrice: max } = priceRange;
      return {
        id,
        handle,
        title,
        available: availableForSale,
        ...(featuredImage && {
          image: { url: featuredImage.url, alt: featuredImage.altText ?? "" },
        }),
        price: { min: min.amount, max: max.amount, currency: min.currencyCode },
      };
    },
  );
  return { products, total: products.length, page: 1 };
}

export const readProductsOfCollection = async (request: Request, handle: string) =>
  toResults(
    found(
      dataOf(await connect(request).graphql(PRODUCTS_OF_COLLECTION, { variables: { handle } }))
        .collection,
    ).products.nodes,
  );

export const searchShopify = async (request: Request, q: string) =>
  toResults(
    dataOf(await connect(request).graphql(SEARCH, { variables: { q } })).search.nodes.filter(
      (node) => node.__typename === "Product",
    ),
  );
