import { Connection, type Entity, Refusal } from "./shopify-graphql.ts";

/** The words of the tests for a Shopify store. `toRoot` gives it the shape of the Admin API. */
export interface TestStore {
  /** The first locale is the primary one. */
  locales: { locale: string; published: boolean }[];
  markets: TestMarket[];
  /** The country whose market is for all countries without one. */
  backupRegion?: string;
  /** False when the merchant removed the sales channel. */
  hasOnlineStore?: boolean;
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
  /** The name of an option that has the `second` value of each variant. */
  secondOption?: string;
  variants?: TestVariant[];
  metafields?: Record<string, { value: string; translations?: Translations }>;
  translations?: Translations;
  updatedAt?: Date;
};

export type TestVariant = {
  value: string;
  second?: string;
  isSoldOut?: boolean;
  price: number;
  compareAt?: number;
  /** The prices that a merchant set for a market, by the ID of the market and in its currency. */
  fixed?: Record<number, { price: number; compareAt?: number }>;
  translations?: Translations;
};

export type TestCollection = {
  id: number;
  title: string;
  /** The members, in the order that the merchant gave them by hand. */
  productIds: number[];
  /** Without it, the collection has the order of `productIds`. */
  sortOrder?: string;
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
const variantId = (productId: number, index: number) =>
  gid("ProductVariant", `${productId}${index}`);
const MAX_COUNT = 25_000;
/** The documentation of Shopify says that a count stops there, and gives one more for a larger list. */
const count = (value: number) =>
  value > MAX_COUNT
    ? { count: MAX_COUNT + 1, precision: "AT_LEAST" }
    : { count: value, precision: "EXACT" };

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

const priceOf = ({ variants = [] }: TestProduct) => Math.min(...variants.map(({ price }) => price));
/** The false Shopify knows no sales and no relevance, so these orders use the ID. */
const BY_KEY: Record<string, (a: TestProduct, b: TestProduct) => number> = {
  TITLE: (a, b) => (a.title < b.title ? -1 : 1),
  PRICE: (a, b) => priceOf(a) - priceOf(b),
  CREATED: (a, b) => a.id - b.id,
  ID: (a, b) => a.id - b.id,
  BEST_SELLING: (a, b) => (a.id % 3) - (b.id % 3),
  RELEVANCE: (a, b) => (a.id % 4) - (b.id % 4),
};
/** The sort key that gives the same list. A real store gave the same list for each of them. */
const KEY_OF_ORDER: Record<string, [key: string, reverse?: boolean]> = {
  MOST_RELEVANT: ["RELEVANCE"],
  BEST_SELLING: ["BEST_SELLING"],
  ALPHA_ASC: ["TITLE"],
  ALPHA_DESC: ["TITLE", true],
  PRICE_ASC: ["PRICE"],
  PRICE_DESC: ["PRICE", true],
  CREATED: ["CREATED"],
  CREATED_DESC: ["CREATED", true],
};

const indexes = new WeakMap<TestProduct[], Map<number, TestProduct>>();
/** Keeps the index of each list, because a large collection has many pages. */
function indexById(products: TestProduct[]) {
  const known = indexes.get(products);
  if (known) return known;
  const index = new Map(products.map((product) => [product.id, product]));
  indexes.set(products, index);
  return index;
}

/** Gives the products of a collection as its page in the shop shows them. */
export function listMembers(
  { products }: Pick<TestStore, "products">,
  { productIds, sortOrder = "MANUAL" }: TestCollection,
  sortKey: unknown = "COLLECTION_DEFAULT",
  reverse: unknown = false,
): TestProduct[] {
  const byId = indexById(products);
  const members = productIds.flatMap((id) => byId.get(id) ?? []);
  const isDefault = sortKey === "COLLECTION_DEFAULT";
  const [key, isReversed] = isDefault ? (KEY_OF_ORDER[sortOrder] ?? []) : [String(sortKey)];
  if (!key || key === "MANUAL") return members;
  const compare = BY_KEY[key];
  if (!compare) throw new Refusal(`The false Shopify cannot sort by ${key}`, "INVALID");
  // A real store gave products without a sale in the same order each time, so the ID decides here.
  const sorted = members.toSorted((a, b) => compare(a, b) || a.id - b.id);
  return isReversed || reverse ? sorted.toReversed() : sorted;
}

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

/**
 * `onPricesRead` gets the size of each page of fixed prices that the app asks for, and
 * `onCollectionRead` gets the ID of the collection for each page of its products.
 */
export function toRoot(
  store: TestStore,
  onPricesRead = (_first: number) => {},
  onCollectionRead = (_id: number) => {},
): Entity {
  const active = store.markets.filter(({ isActive = true }) => isActive);
  // A country can be in "Europe" and in "Germany". The smallest market wins.
  const bySize = active.toSorted((a, b) => a.countries.length - b.countries.length);
  const marketOf = ({ context }: Record<string, unknown>) =>
    bySize.find(({ countries }) => countries.includes((context as { country: string }).country));
  const publishedOn = (channels: readonly string[]) => (args: Record<string, unknown>) =>
    channels.some((channel) => publicationId(channel) === args.publicationId);
  const findProduct = (id: number) => indexById(store.products).get(id);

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
      secondOption,
      variants = [{ value: "Default Title", price: 10 }],
      metafields = {},
    } = product;
    const optionValue = ({ value, translations }: (typeof variants)[number]) => ({
      id: gid("ProductOptionValue", `${id}${variants.findIndex((v) => v.value === value)}`),
      name: value,
      translations: translator(translations),
    });
    const seconds = [...new Set(variants.flatMap(({ second }) => second ?? []))];
    const secondValue = (value: string) => ({
      id: gid("ProductOptionValue", `${id}00${seconds.indexOf(value)}`),
      name: value,
      translations: translator(),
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
        ...(secondOption
          ? [
              {
                id: gid("ProductOption", `${id}00`),
                name: secondOption,
                position: 2,
                translations: translator(),
                optionValues: seconds.map(secondValue),
              },
            ]
          : []),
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
      collections: () =>
        new Connection(
          store.collections.filter(({ productIds }) => productIds.includes(id)).map(toCollection),
        ),
      variantsCount: count(variants.length),
      variants: new Connection(
        variants.map((variant, index) => ({
          __typename: "ProductVariant",
          id: variantId(id, index),
          position: index + 1,
          sku: `SKU-${id}-${index}`,
          availableForSale: !variant.isSoldOut,
          selectedOptions: [
            {
              name: option?.name ?? "Title",
              value: variant.value,
              optionValue: optionValue(variant),
            },
            ...(secondOption && variant.second
              ? [
                  {
                    name: secondOption,
                    value: variant.second,
                    optionValue: secondValue(variant.second),
                  },
                ]
              : []),
          ],
          contextualPricing: (args: Record<string, unknown>) => {
            const {
              id: market = 0,
              rate,
              currency,
            } = marketOf(args) ?? { rate: 1, currency: "GBP" };
            const fixed = variant.fixed?.[market];
            const { price, compareAt } = fixed ?? variant;
            const money = (amount: number) => ({
              amount: String(fixed ? amount : amount * rate),
              currencyCode: currency,
            });
            return {
              price: money(price),
              compareAtPrice: compareAt === undefined ? null : money(compareAt),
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
      sortOrder: collection.sortOrder ?? "MANUAL",
      productsCount: count(productIds.length),
      publishedOnPublication: publishedOn(channels ?? ["online_store"]),
      publishedInContext: () => true,
      translations: translator(translations),
      products: ({ first, after, sortKey, reverse }: Record<string, unknown>) => {
        onCollectionRead(id);
        const start = Number(after ?? 0);
        const end = start + Number(first ?? Number.POSITIVE_INFINITY);
        const products = listMembers(store, collection, sortKey, reverse);
        // Only the products of the page, because a large collection has many pages.
        return new Connection(
          products.map((product, index) =>
            index >= start && index < end ? toProduct(product) : {},
          ),
        );
      },
    };
  };

  /**
   * As the real Shopify: in the order of the variants. A new fixed price changes neither the time of
   * the product nor sends a webhook.
   */
  function* listFixedPrices({ id: market, currency }: TestMarket) {
    for (const { id, variants = [] } of store.products.toSorted((a, b) => a.id - b.id)) {
      for (const [index, { fixed }] of variants.entries()) {
        const found = fixed?.[market];
        if (!found) continue;
        const money = (amount: number) => ({ amount: String(amount), currencyCode: currency });
        yield {
          __typename: "PriceListPrice",
          originType: "FIXED",
          price: money(found.price),
          compareAtPrice: found.compareAt === undefined ? null : money(found.compareAt),
          variant: {
            __typename: "ProductVariant",
            id: variantId(id, index),
            product: { __typename: "Product", id: gid("Product", id) },
          },
        };
      }
    }
  }
  const numberOfVariant = ({ variant }: Entity) =>
    Number(
      String((variant as Entity).id)
        .split("/")
        .at(-1),
    );

  const toPriceList = (market: TestMarket): Entity => ({
    __typename: "PriceList",
    id: gid("PriceList", market.id),
    name: `Prices of market ${market.id}`,
    currency: market.currency,
    fixedPricesCount: () => [...listFixedPrices(market)].length,
    parent: {
      adjustment: {
        type: market.rate < 1 ? "PERCENTAGE_DECREASE" : "PERCENTAGE_INCREASE",
        value: Math.abs(market.rate - 1) * 100,
      },
      settings: { compareAtMode: "ADJUSTED" },
    },
    catalog: { __typename: "MarketCatalog", id: gid("MarketCatalog", market.id), status: "ACTIVE" },
    prices: ({ originType, first }: Record<string, unknown>) => {
      if (originType !== "FIXED") throw new Refusal("Use the fixed prices only", "INVALID");
      onPricesRead(Number(first));
      const prices = [...listFixedPrices(market)];
      return new Connection(
        prices.toSorted((a, b) => numberOfVariant(a) - numberOfVariant(b)),
        numberOfVariant,
      );
    },
  });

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
    priceLists: () => new Connection(active.map(toPriceList)),
    priceList: ({ id }: Record<string, unknown>) => {
      const market = active.find((each) => gid("PriceList", each.id) === id);
      return market ? toPriceList(market) : null;
    },
    shop: { id: gid("Shop", 1), name: "Example", currencyCode: "GBP" },
    shopLocales: ({ published: filter }: Record<string, unknown>) =>
      store.locales
        .map(({ locale, published }, index) => ({ locale, published, primary: index === 0 }))
        .filter(({ published }) => filter === undefined || filter === null || published === filter),
    markets: ({ query = "" }: Record<string, unknown>) =>
      new Connection(
        (/status:'?ACTIVE/i.test(String(query)) ? active : store.markets).map(toMarket),
      ),
    backupRegion: {
      __typename: "MarketRegionCountry",
      id: gid("MarketRegionCountry", 0),
      name: "Backup",
      code: store.backupRegion ?? active[0]?.countries[0] ?? "US",
    },
    publications: () =>
      new Connection(
        CHANNELS.filter(
          (handle) => handle !== "online_store" || store.hasOnlineStore !== false,
        ).map((handle) => ({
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
