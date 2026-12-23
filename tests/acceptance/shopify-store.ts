import { Connection, type Entity, Refusal } from "./shopify-graphql.ts";

/** The words of the tests for a Shopify store. `toRoot` gives it the shape of the Admin API. */
export interface TestStore {
  /** The first locale is the primary one. */
  locales: { locale: string; published: boolean }[];
  markets: TestMarket[];
  definitions: { key: string; type: string; isPublic: boolean }[];
  products: TestProduct[];
  collections: TestCollection[];
}

export type TestMarket = {
  id: number;
  countries: string[];
  currency: string;
  /** The amount of each price in this market, for one unit of the store currency. */
  rate: number;
  isActive?: boolean;
};

type Translations = Record<string, Record<string, string>>;

export type TestProduct = {
  id: number;
  title: string;
  status?: "ACTIVE" | "DRAFT" | "ARCHIVED" | "UNLISTED";
  /** The sales channels that have the product. */
  channels?: ("online_store" | "pos")[];
  /** The IDs of the markets that do not have the product. */
  notIn?: number[];
  description?: string;
  vendor?: string;
  productType?: string;
  tags?: string[];
  images?: number;
  option?: { name: string; translations?: Translations };
  variants?: { value: string; price: number; compareAt?: number; translations?: Translations }[];
  metafields?: Record<string, { value: string; translations?: Translations }>;
  translations?: Translations;
  updatedAt?: Date;
};

export type TestCollection = {
  id: number;
  title: string;
  productIds: number[];
  channels?: ("online_store" | "pos")[];
  translations?: Translations;
  updatedAt?: Date;
};

export const gid = (type: string, id: number | string) => `gid://shopify/${type}/${id}`;

const CHANNELS = ["online_store", "pos"] as const;
const publicationId = (channel: string) =>
  gid("Publication", CHANNELS.indexOf(channel as "pos") + 1);
/** Shopify gives a time without milliseconds. */
const toTime = (date = new Date(0)) => date.toISOString().replace(/\.\d+/, "");
const count = (value: number) => ({ count: value, precision: "EXACT" });

/** Shopify gives a list with one object for each translated text of the locale. */
const translator =
  (translations: Translations = {}) =>
  ({ locale, marketId }: Record<string, unknown>) =>
    marketId
      ? []
      : Object.entries(translations[String(locale)] ?? {}).map(([key, value]) => ({
          key,
          value,
          locale,
          market: null,
          outdated: false,
        }));

type Listed = { id: number; updatedAt?: Date };

/** The only filter and the only order that the false Shopify knows are the time of the last change. */
function listOf<T extends Listed>(
  items: T[],
  { query, sortKey, reverse }: Record<string, unknown>,
) {
  let found = items;
  if (query) {
    // The real Shopify reads a time without quotes only to its first colon, and gives a warning.
    const [, operator, time] = /^updated_at:(>=?)'([^']+)'$/.exec(String(query)) ?? [];
    if (!time) throw new Refusal(`The false Shopify cannot search for ${query}`, "INVALID");
    found = items.filter(({ updatedAt }) => {
      const changedAt = toTime(updatedAt);
      return operator === ">="
        ? changedAt >= toTime(new Date(time))
        : changedAt > toTime(new Date(time));
    });
  }
  if (sortKey === "UPDATED_AT") {
    found = found.toSorted((a, b) => Number(a.updatedAt ?? 0) - Number(b.updatedAt ?? 0));
  }
  return reverse ? found.toReversed() : found;
}

export function toRoot(store: TestStore): Entity {
  const active = store.markets.filter(({ isActive = true }) => isActive);
  const marketOf = ({ context }: Record<string, unknown>) =>
    active.find(({ countries }) => countries.includes((context as { country: string }).country));
  const publishedOn = (channels: readonly string[]) => (args: Record<string, unknown>) =>
    channels.some((channel) => publicationId(channel) === args.publicationId);
  let byId: Map<number, TestProduct> | undefined;
  const findProduct = (id: number) => {
    byId ??= new Map(store.products.map((product) => [product.id, product]));
    return byId.get(id);
  };

  const toMarket = ({ id, countries, currency, isActive = true }: TestMarket): Entity => ({
    __typename: "Market",
    id: gid("Market", id),
    name: `Market ${id}`,
    handle: `market-${id}`,
    status: isActive ? "ACTIVE" : "DRAFT",
    type: "REGION",
    currencySettings: { baseCurrency: { currencyCode: currency }, localCurrencies: false },
    conditions: {
      conditionTypes: ["REGION"],
      regionsCondition: {
        applicationLevel: "SPECIFIED",
        regions: new Connection(
          countries.map((code) => ({
            __typename: "MarketRegionCountry",
            id: gid("MarketRegionCountry", code),
            name: code,
            code,
            currency: { currencyCode: currency },
          })),
        ),
      },
    },
  });

  const toProduct = (product: TestProduct): Entity => {
    const {
      id,
      status = "ACTIVE",
      channels = ["online_store"],
      notIn = [],
      option,
      variants = [{ value: "Default Title", price: 10 }],
      metafields = {},
    } = product;
    const optionValue = ({ value, translations }: (typeof variants)[number]) => ({
      id: gid("ProductOptionValue", `${id}${variants.findIndex((v) => v.value === value)}`),
      name: value,
      translations: translator(translations),
    });
    return {
      __typename: "Product",
      id: gid("Product", id),
      title: product.title,
      updatedAt: toTime(product.updatedAt),
      handle: `product-${id}`,
      descriptionHtml: product.description ?? "",
      description: (product.description ?? "").replaceAll(/<[^>]*>/g, ""),
      vendor: product.vendor ?? "",
      productType: product.productType ?? "",
      tags: product.tags ?? [],
      status,
      isGiftCard: false,
      hasOnlyDefaultVariant: !option,
      // It says nothing about the status, so a draft can be on a sales channel.
      publishedOnPublication: publishedOn(channels),
      // As the real Shopify: true also for a draft and for a product without a sales channel.
      publishedInContext: (args: Record<string, unknown>) => {
        const market = marketOf(args);
        return !market || !notIn.includes(market.id);
      },
      translations: translator(product.translations),
      options: [
        {
          id: gid("ProductOption", id),
          name: option?.name ?? "Title",
          position: 1,
          translations: translator(option?.translations),
          optionValues: variants.map(optionValue),
        },
      ],
      media: new Connection(
        Array.from({ length: product.images ?? 0 }, (_, index) => ({
          __typename: "MediaImage",
          id: gid("MediaImage", `${id}${index}`),
          mediaContentType: "IMAGE",
          alt: index === 0 ? `Image of ${product.title}` : null,
          image: { url: `https://cdn.example.test/${id}-${index}.jpg` },
          translations: translator(),
        })),
      ),
      metafield: ({ namespace, key }: Record<string, unknown>) => {
        const name = namespace ? `${namespace}.${key}` : String(key);
        const found = metafields[name];
        const definition = store.definitions.find((candidate) => candidate.key === name);
        return found && definition
          ? {
              id: gid("Metafield", id),
              namespace: name.split(".")[0],
              key: name.split(".")[1],
              type: definition.type,
              value: found.value,
              jsonValue: /^(single|multi)_line/.test(definition.type)
                ? found.value
                : JSON.parse(found.value),
              translations: translator(found.translations),
            }
          : null;
      },
      variantsCount: count(variants.length),
      variants: new Connection(
        variants.map((variant, index) => ({
          __typename: "ProductVariant",
          id: gid("ProductVariant", `${id}${index}`),
          position: index + 1,
          sku: `SKU-${id}-${index}`,
          availableForSale: true,
          selectedOptions: [
            {
              name: option?.name ?? "Title",
              value: variant.value,
              optionValue: optionValue(variant),
            },
          ],
          contextualPricing: (args: Record<string, unknown>) => {
            const { rate, currency } = marketOf(args) ?? { rate: 1, currency: "GBP" };
            const money = (amount: number) => ({
              amount: String(amount * rate),
              currencyCode: currency,
            });
            return {
              price: money(variant.price),
              compareAtPrice: variant.compareAt === undefined ? null : money(variant.compareAt),
            };
          },
        })),
      ),
    };
  };

  const toCollection = (collection: TestCollection): Entity => {
    const { id, title, productIds, channels, translations, updatedAt } = collection;
    return {
      __typename: "Collection",
      id: gid("Collection", id),
      title,
      updatedAt: toTime(updatedAt),
      handle: `collection-${id}`,
      descriptionHtml: "",
      description: "",
      productsCount: count(productIds.length),
      publishedOnPublication: publishedOn(channels ?? ["online_store"]),
      publishedInContext: () => true,
      translations: translator(translations),
      products: new Connection(
        productIds.flatMap((productId) => {
          const product = findProduct(productId);
          return product ? [toProduct(product)] : [];
        }),
      ),
    };
  };

  const readNode = (id: unknown): Entity | null => {
    const [, type, number] = /^gid:\/\/shopify\/(\w+)\/(\d+)$/.exec(String(id)) ?? [];
    if (!type) throw new Refusal(`Invalid ID ${id}`, "INVALID");
    const product = type === "Product" && findProduct(Number(number));
    if (product) return toProduct(product);
    const collection =
      type === "Collection" && store.collections.find((each) => each.id === Number(number));
    return collection ? toCollection(collection) : null;
  };

  return {
    product: ({ id }: Record<string, unknown>) => readNode(id),
    collection: ({ id }: Record<string, unknown>) => readNode(id),
    node: ({ id }: Record<string, unknown>) => readNode(id),
    nodes: ({ ids }: Record<string, unknown>) => (ids as string[]).map(readNode),
    priceLists: () =>
      new Connection(
        active.map(({ id, currency, rate }) => ({
          __typename: "PriceList",
          id: gid("PriceList", id),
          name: `Prices of market ${id}`,
          currency,
          fixedPricesCount: 0,
          parent: {
            adjustment: {
              type: rate < 1 ? "PERCENTAGE_DECREASE" : "PERCENTAGE_INCREASE",
              value: Math.abs(rate - 1) * 100,
            },
            settings: { compareAtMode: "ADJUSTED" },
          },
          catalog: { __typename: "MarketCatalog", id: gid("MarketCatalog", id), status: "ACTIVE" },
        })),
      ),
    shop: { id: gid("Shop", 1), name: "Example", currencyCode: "GBP" },
    shopLocales: ({ published: filter }: Record<string, unknown>) =>
      store.locales
        .map(({ locale, published }, index) => ({ locale, published, primary: index === 0 }))
        .filter(({ published }) => filter === undefined || filter === null || published === filter),
    markets: ({ query = "" }: Record<string, unknown>) =>
      new Connection(
        (/status:'?ACTIVE/i.test(String(query)) ? active : store.markets).map(toMarket),
      ),
    publications: () =>
      new Connection(
        CHANNELS.map((handle) => ({
          __typename: "Publication",
          id: publicationId(handle),
          name: handle,
          channels: new Connection([{ handle, name: handle, app: { handle, title: handle } }]),
        })),
      ),
    metafieldDefinitions: ({ ownerType }: Record<string, unknown>) => {
      if (ownerType !== "PRODUCT") throw new Refusal("Unknown owner type", "INVALID");
      return new Connection(
        store.definitions.map(({ key, type, isPublic }) => ({
          namespace: key.split(".")[0],
          key: key.split(".")[1],
          type: { name: type },
          access: { storefront: isPublic ? "PUBLIC_READ" : "NONE" },
        })),
      );
    },
    productsCount: ({ limit }: Record<string, unknown>) =>
      // Shopify counts to 10,000 without this argument.
      limit === null
        ? count(store.products.length)
        : { count: Math.min(store.products.length, 10_000), precision: "AT_LEAST" },
    collectionsCount: () => count(store.collections.length),
    products: (args: Record<string, unknown>) =>
      new Connection(function* () {
        for (const product of listOf(store.products, args)) yield toProduct(product);
      }),
    collections: (args: Record<string, unknown>) =>
      new Connection(listOf(store.collections, args).map(toCollection)),
  };
}
