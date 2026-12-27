import type {
  Collection,
  Image,
  LocalizedText,
  Metafield,
  Price,
  Product,
  Variant,
} from "@primrow/core";
import type { Line } from "./bulk.ts";
import { isTextType, toMetafield } from "./metafields.ts";
import type { Plan } from "./plan.ts";

/**
 * A query asks for the same field for each locale, market and metafield, and each answer needs its
 * own name: the prefix and the position in the plan.
 */
type Translated = { [name: `locale${number}`]: { key: string; value: string | null }[] };
type Money = { amount: string; currencyCode: string };

type ProductLine = Translated & {
  id: string;
  handle: string;
  title: string;
  descriptionHtml: string;
  vendor: string;
  productType: string;
  tags: string[];
  status: string;
  hasOnlyDefaultVariant: boolean;
  isInOnlineStore: boolean;
  options: (Translated & { name: string; optionValues: (Translated & { name: string })[] })[];
} & { [name: `market${number}`]: boolean } & {
  [name: `metafield${number}`]: (Translated & { value: string }) | null;
};

type VariantLine = {
  id: string;
  sku: string | null;
  availableForSale: boolean;
  selectedOptions: { name: string; value: string }[];
} & { [name: `market${number}`]: { price: Money; compareAtPrice: Money | null } };

/** The image is null while Shopify processes it. */
type ImageLine = Translated & { id: string; alt: string | null; image: { url: string } | null };

type CollectionLine = Translated & {
  id: string;
  handle: string;
  title: string;
  descriptionHtml: string;
  isInOnlineStore: boolean;
};

export interface Item {
  root: Line;
  /** The lines of its connections. */
  children: Line[];
}

type ItemType = "Product" | "Collection";

export const toItemId = (type: ItemType, number: number) => `gid://shopify/${type}/${number}`;
/** All other items are collections. */
export const isProductId = (id: string) => id.startsWith("gid://shopify/Product/");

/** GraphQL and JSON write a text in the same way. */
const quote = (text: string) => JSON.stringify(text);

const translationFields = ({ translations }: Plan) =>
  translations
    .map((locale, i) => `locale${i}: translations(locale: ${quote(locale)}) { key value }`)
    .join(" ");

const inOnlineStore = ({ publicationId }: Plan) =>
  `isInOnlineStore: publishedOnPublication(publicationId: ${quote(publicationId)})`;

/**
 * The orders that a merchant can select for a collection. The sort arguments give the same list,
 * also when the collection has the manual order now. We change the manual order ourselves. A product
 * that moves between two pages would be absent, so there the pages have the order of the IDs.
 */
const SORT_ARGUMENTS = {
  MANUAL: "sortKey: ID",
  MOST_RELEVANT: "sortKey: RELEVANCE",
  BEST_SELLING: "sortKey: BEST_SELLING",
  ALPHA_ASC: "sortKey: TITLE",
  ALPHA_DESC: "sortKey: TITLE, reverse: true",
  PRICE_ASC: "sortKey: PRICE",
  PRICE_DESC: "sortKey: PRICE, reverse: true",
  CREATED: "sortKey: CREATED",
  CREATED_DESC: "sortKey: CREATED, reverse: true",
};
export type SortOrder = keyof typeof SORT_ARGUMENTS;
export const isSortOrder = (text: string): text is SortOrder => Object.hasOwn(SORT_ARGUMENTS, text);

/** The bulk query and the read of one item use the same fields, so that they give the same item. */
export interface Selection {
  fields: string;
  connections: { name: string; filter?: string; fields: string }[];
}

export function selectProduct(plan: Plan): Selection {
  const translations = translationFields(plan);
  const forEachMarket = (field: (context: string) => string) =>
    plan.markets
      .map(({ country }, i) => `market${i}: ${field(`context: { country: ${country} }`)}`)
      .join(" ");
  const metafields = plan.metafields.map(({ namespace, key, type }, i) => {
    const field = `metafield(namespace: ${quote(namespace)}, key: ${quote(key)})`;
    return `metafield${i}: ${field} { value ${isTextType(type) ? translations : ""} }`;
  });
  return {
    fields: `
      id handle title descriptionHtml vendor productType tags status hasOnlyDefaultVariant
      ${inOnlineStore(plan)}
      ${translations}
      ${forEachMarket((context) => `publishedInContext(${context})`)}
      ${metafields.join(" ")}
      options { name ${translations} optionValues { name ${translations} } }`,
    connections: [
      {
        name: "media",
        filter: 'query: "media_type:IMAGE"',
        fields: `... on MediaImage { id alt image { url } ${translations} }`,
      },
      {
        name: "variants",
        fields: `
          id sku availableForSale selectedOptions { name value }
          ${forEachMarket(
            (context) =>
              `contextualPricing(${context}) { price { amount currencyCode } compareAtPrice { amount currencyCode } }`,
          )}`,
      },
    ],
  };
}

/** Without `sortOrder`, the products have the order that the collection has now. */
export const selectCollection = (plan: Plan, sortOrder?: SortOrder): Selection => ({
  fields: `
    id handle title descriptionHtml
    ${inOnlineStore(plan)}
    ${translationFields(plan)}`,
  connections: [
    { name: "products", ...(sortOrder && { filter: SORT_ARGUMENTS[sortOrder] }), fields: "id" },
  ],
});

const bulkQuery = (name: string, { fields, connections }: Selection) => `{ ${name} { edges { node {
  ${fields}
  ${connections
    .map(
      ({ name, filter, fields }) =>
        `${name}${filter ? `(${filter})` : ""} { edges { node { ${fields} } } }`,
    )
    .join(" ")}
} } } }`;

export const productsQuery = (plan: Plan) => bulkQuery("products", selectProduct(plan));
export const collectionsQuery = (plan: Plan) => bulkQuery("collections", selectCollection(plan));

/** Shopify can give an item two times when it changes during the operation. */
export const uniqueById = <T extends { id: string }>(items: T[]): T[] => [
  ...new Map(items.map((item) => [item.id, item])).values(),
];

/** Leaves out each translation that does not exist or is empty. */
function localize(
  { locale, translations }: Plan,
  original: string,
  owner: Translated | undefined,
  key: string,
): LocalizedText {
  const texts: LocalizedText = { [locale]: original };
  translations.forEach((locale, i) => {
    const text = owner?.[`locale${i}`]?.find((translation) => translation.key === key)?.value;
    if (text) texts[locale] = text;
  });
  return texts;
}

function toPrice({ price, compareAtPrice }: { price: Money; compareAtPrice: Money | null }): Price {
  const isReduced = compareAtPrice && Number(compareAtPrice.amount) > Number(price.amount);
  return {
    amount: price.amount,
    currency: price.currencyCode,
    ...(isReduced && { compareAt: compareAtPrice.amount }),
  };
}

export function toProduct({ root, children }: Item, plan: Plan): Product {
  const product = root as ProductLine;
  const localized = (original: string, owner: Translated | undefined, key: string) =>
    localize(plan, original, owner, key);

  // Shopify gives a product without options one option with the name "Title".
  const options = new Map(
    (product.hasOnlyDefaultVariant ? [] : product.options).map((option) => [
      option.name,
      {
        name: localized(option.name, option, "name"),
        values: new Map(option.optionValues.map((value) => [value.name, value])),
      },
    ]),
  );

  const toVariant = (variant: VariantLine): Variant => ({
    id: variant.id,
    ...(variant.sku && { sku: variant.sku }),
    available: variant.availableForSale,
    options: variant.selectedOptions.flatMap(({ name, value }) => {
      const option = options.get(name);
      if (!option) return [];
      return [{ name: option.name, value: localized(value, option.values.get(value), "name") }];
    }),
    prices: Object.fromEntries(
      plan.markets.flatMap(({ id }, i) => {
        const pricing = variant[`market${i}`];
        return pricing ? [[id, toPrice(pricing)]] : [];
      }),
    ),
  });

  const toImage = (line: ImageLine): Image[] =>
    line.image
      ? [{ url: line.image.url, ...(line.alt && { alt: localized(line.alt, line, "alt") }) }]
      : [];

  const metafields: Record<string, Metafield> = {};
  plan.metafields.forEach(({ namespace, key, type }, i) => {
    const found = product[`metafield${i}`];
    const texts = found && localized(found.value, found, "value");
    const metafield = texts && toMetafield(type, plan.locale, texts);
    if (metafield) metafields[`${namespace}.${key}`] = metafield;
  });

  // The publication in a market says nothing about the status or the sales channel.
  const isShown = product.status === "ACTIVE" && product.isInOnlineStore;
  const lines = uniqueById(children);
  return {
    id: product.id,
    handle: localized(product.handle, product, "handle"),
    title: localized(product.title, product, "title"),
    description: localized(product.descriptionHtml, product, "body_html"),
    ...(product.vendor && { vendor: product.vendor }),
    ...(product.productType && {
      productType: localized(product.productType, product, "product_type"),
    }),
    tags: product.tags,
    images: lines.filter((line): line is ImageLine => "image" in line).flatMap(toImage),
    publishedIn: plan.markets
      .filter((_, i) => isShown && product[`market${i}`])
      .map(({ id }) => id),
    variants: lines.filter((line): line is VariantLine => "sku" in line).map(toVariant),
    metafields,
  };
}

/** Gives undefined for a collection that shoppers cannot see. */
export function toCollection({ root, children }: Item, plan: Plan): Collection | undefined {
  const collection = root as CollectionLine;
  if (!collection.isInOnlineStore) return undefined;
  const { id, handle, title, descriptionHtml } = collection;
  return {
    id,
    handle: localize(plan, handle, collection, "handle"),
    title: localize(plan, title, collection, "title"),
    ...(descriptionHtml && {
      description: localize(plan, descriptionHtml, collection, "body_html"),
    }),
    productIds: uniqueById(children).map(({ id }) => id),
  };
}
