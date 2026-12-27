import type { Locale } from "@primrow/core";
import { type Graphql, ShopifyError } from "./api.ts";
import { productsQuery } from "./items.ts";
import { isImportable } from "./metafields.ts";

/** The settings of a shop that decide which fields the import reads. */
export interface Plan {
  /** The locale of the original texts. */
  locale: Locale;
  /** The locales of the translations that shoppers can see. */
  translations: Locale[];
  /** The publication of the Online Store. */
  publicationId: string;
  markets: PlannedMarket[];
  /** The shoppers from a country without a market get the market of this country. */
  backupCountry?: string;
  metafields: MetafieldDefinition[];
  /**
   * The price lists of the markets. Only for a comparison: Shopify does not tell when the price of a
   * product in a market changes because of these.
   */
  priceLists: PriceList[];
}

export interface PriceList {
  id: string;
  catalog: { status: string };
}

/** Shopify gives prices and publications only for a country, so one country stands for the market. */
export interface PlannedMarket {
  id: string;
  country: string;
  currency: string;
  /** All its countries. The most specific market with a country has the shoppers of the country. */
  countries: string[];
}

export interface MetafieldDefinition {
  namespace: string;
  key: string;
  type: string;
}

export const IMPORT_FAILURES = [
  /** The owner of the app must turn on bulk queries in the Dev Dashboard. */
  "bulk_access_denied",
  /** The app does not have all access scopes. */
  "access_denied",
  /** The app is not installed, or Shopify refused its tokens. */
  "no_access",
  /** The shop has no Online Store, so we cannot know what its shoppers can see. */
  "no_online_store",
  /** The file does not have all lines, or the database refused too many items. */
  "unusable_file",
  "shopify_refused",
  "unexpected_error",
] as const;
export type ImportFailure = (typeof IMPORT_FAILURES)[number];

/** The import must stop, because the same work gives the same result. */
export class ImportError extends Error {
  override name = "ImportError";
  readonly reason: ImportFailure;

  constructor(reason: ImportFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface ShopifyMarket {
  id: string;
  /** Null when the market takes its settings from a different market. */
  currencySettings: { baseCurrency: { currencyCode: string } } | null;
  conditions: { regionsCondition: { regions: { nodes: Partial<Region>[] } } | null } | null;
}

interface Region {
  code: string;
  currency: { currencyCode: string };
}

/**
 * Shopify refuses a bulk query with more than 65,535 bytes. It also refuses a shorter query with too
 * many fields, but gives no number. In tests, the shortest one that it refused had 61,000 bytes.
 */
const MAX_QUERY_LENGTH = 40_000;

const MARKETS = `query ($after: String) {
  page: markets(first: 50, after: $after, type: REGION, query: "status:ACTIVE") {
    nodes {
      id
      currencySettings { baseCurrency { currencyCode } }
      conditions { regionsCondition { regions(first: 250) {
        nodes { ... on MarketRegionCountry { code currency { currencyCode } } }
      } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;
/** The merchant selects one country for the shoppers from countries without a market. */
const BACKUP_REGION = "{ backupRegion { ... on MarketRegionCountry { code } } }";
const PUBLICATIONS = `query ($after: String) {
  page: publications(first: 50, after: $after) {
    nodes { id channels(first: 10) { nodes { handle } } }
    pageInfo { hasNextPage endCursor }
  }
}`;
const METAFIELD_DEFINITIONS = `query ($after: String) {
  page: metafieldDefinitions(ownerType: PRODUCT, first: 250, after: $after) {
    nodes { namespace key type { name } access { storefront } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const PRICE_LISTS = `query ($after: String) {
  page: priceLists(first: 50, after: $after) {
    nodes {
      id currency
      parent { adjustment { type value } settings { compareAtMode } }
      catalog { __typename id status }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** Stops when it has more items than `max`. */
export async function readAll<T>(graphql: Graphql, query: string, max = Infinity): Promise<T[]> {
  const all: T[] = [];
  let after: string | null = null;
  do {
    const { page }: { page: Page<T> } = await graphql(query, { after });
    all.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after !== null && all.length <= max);
  return all;
}

export interface Page<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/** The locale of the original texts, and the other locales that shoppers can see. */
export async function readLocales(graphql: Graphql) {
  const { shopLocales } = await graphql<{
    shopLocales: { locale: Locale; primary: boolean; published: boolean }[];
  }>("{ shopLocales { locale primary published } }");
  const primary = shopLocales.find((locale) => locale.primary);
  if (!primary) throw new ShopifyError("Shopify gave no primary locale", 200);
  const others = shopLocales.filter((locale) => locale.published && locale !== primary);
  return { locale: primary.locale, translations: others.map(({ locale }) => locale).toSorted() };
}

/**
 * Selects the country that gives the prices of each market. For a country in more than one market,
 * Shopify gives the price of the most specific market: "Germany" and not "Europe". Thus the country
 * must have its shoppers in this market. Then a country with the base currency of the market is best,
 * and then one in few markets. Leaves out a market without a country.
 */
export function chooseCountries(markets: ShopifyMarket[]): PlannedMarket[] {
  // A different order in the next answer of Shopify is not a change, so the plan has its own order.
  const all = markets
    .map(({ id, currencySettings, conditions }) => ({
      id,
      base: currencySettings?.baseCurrency.currencyCode,
      regions: (conditions?.regionsCondition?.regions.nodes ?? [])
        .filter((region): region is Region => region.code !== undefined)
        .toSorted((a, b) => (a.code < b.code ? -1 : 1)),
    }))
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const byCountry = Map.groupBy(
    all.flatMap(({ regions }) => regions),
    ({ code }) => code,
  );
  const marketsOf = ({ code }: Region) => byCountry.get(code)?.length ?? 0;
  // The last one wins. The core uses the same order: the fewest countries, then the lowest ID.
  const winners = new Map(
    all
      .toReversed()
      .toSorted((a, b) => b.regions.length - a.regions.length)
      .flatMap(({ id, regions }) => regions.map(({ code }) => [code, id])),
  );

  return all.flatMap(({ id, base, regions }) => {
    const byCurrency = Map.groupBy(regions, ({ currency }) => currency.currencyCode);
    const [mostUsed] = [...byCurrency].toSorted(([, a], [, b]) => b.length - a.length);
    const prefer = (some: Region[], isBetter: (region: Region) => boolean) =>
      some.some(isBetter) ? some.filter(isBetter) : some;
    const own = prefer(regions, ({ code }) => winners.get(code) === id);
    const inBase = prefer(own, ({ currency }) => currency.currencyCode === (base ?? mostUsed?.[0]));
    const [best] = inBase.toSorted((a, b) => marketsOf(a) - marketsOf(b));
    if (!best) return [];
    const countries = regions.map(({ code }) => code);
    return [{ id, country: best.code, currency: best.currency.currencyCode, countries }];
  });
}

const sortBy = <T>(all: T[], keyOf: (one: T) => string) =>
  all.toSorted((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));

/** Leaves out the last metafields until Shopify can accept the query for the products. */
export function limitMetafields(plan: Plan): Plan {
  const metafields = [...plan.metafields];
  while (
    metafields.length > 0 &&
    productsQuery({ ...plan, metafields }).length > MAX_QUERY_LENGTH
  ) {
    metafields.pop();
  }
  return { ...plan, metafields };
}

export async function readPlan(graphql: Graphql, log: (message: string) => void): Promise<Plan> {
  const { locale, translations } = await readLocales(graphql);

  const publications = await readAll<{
    id: string;
    channels: { nodes: { handle: string }[] };
  }>(graphql, PUBLICATIONS);
  const onlineStore = publications.find(({ channels }) =>
    channels.nodes.some(({ handle }) => handle === "online_store"),
  );
  if (!onlineStore) throw new ImportError("no_online_store", "The shop has no Online Store");

  const activeMarkets = await readAll<ShopifyMarket>(graphql, MARKETS);
  const markets = chooseCountries(activeMarkets);
  const { backupRegion } = await graphql<{ backupRegion: { code?: string } | null }>(BACKUP_REGION);

  const definitions = await readAll<{
    namespace: string;
    key: string;
    type: { name: string };
    access: { storefront: string | null };
  }>(graphql, METAFIELD_DEFINITIONS);
  const usable = definitions
    .filter(({ access, type }) => access.storefront === "PUBLIC_READ" && isImportable(type.name))
    .map(({ namespace, key, type }) => ({ namespace, key, type: type.name }));
  const priceLists = await readAll<{
    id: string;
    catalog: { __typename: string; id: string; status: string } | null;
  }>(graphql, PRICE_LISTS);
  const limited = limitMetafields({
    locale,
    translations,
    publicationId: onlineStore.id,
    markets,
    ...(backupRegion?.code && { backupCountry: backupRegion.code }),
    metafields: usable,
    priceLists: priceLists.flatMap((list) =>
      // The other catalogs have prices for companies, and no shopper sees them.
      list.catalog?.__typename === "MarketCatalog" ? [{ ...list, catalog: list.catalog }] : [],
    ),
  });

  // As for the markets, a different order in the next answer of Shopify is not a change.
  const plan = {
    ...limited,
    metafields: sortBy(limited.metafields, ({ namespace, key }) => `${namespace}.${key}`),
    priceLists: sortBy(limited.priceLists, ({ id }) => id),
  };

  const leftOut = [
    activeMarkets.length - markets.length,
    usable.length - plan.metafields.length,
  ] as const;
  if (leftOut.some((count) => count > 0)) {
    log(`leaves out ${leftOut[0]} markets and ${leftOut[1]} metafields`);
  }
  return plan;
}
