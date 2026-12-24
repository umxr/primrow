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
  /** The countries whose shoppers are in this market and in no other one. */
  countries: string[];
  /** True when the shoppers from all other countries are also in this market. */
  isFallback: boolean;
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
  /** The file does not have all lines, or the database refused each product. */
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
  return { locale: primary.locale, translations: others.map(({ locale }) => locale) };
}

/**
 * Selects a country that uses the base currency of the market. For a country in more than one
 * market, Shopify can give the price of a different market, so the country with the fewest markets
 * is best. Leaves out a market without a country.
 */
export function chooseCountries(markets: ShopifyMarket[], backup?: string): PlannedMarket[] {
  const regionsOf = ({ conditions }: ShopifyMarket) =>
    (conditions?.regionsCondition?.regions.nodes ?? []).filter(
      (region): region is Region => region.code !== undefined,
    );
  const byCountry = Map.groupBy(markets.flatMap(regionsOf), ({ code }) => code);
  const marketsOf = ({ code }: Region) => byCountry.get(code)?.length ?? 0;
  // For Shopify, the most specific market wins: "Germany" and not "Europe".
  const winners = new Map<string, string>();
  for (const market of markets.toSorted((a, b) => regionsOf(b).length - regionsOf(a).length)) {
    for (const { code } of regionsOf(market)) winners.set(code, market.id);
  }

  return markets.flatMap((market) => {
    const regions = regionsOf(market);
    const byCurrency = Map.groupBy(regions, ({ currency }) => currency.currencyCode);
    const [mostUsed] = [...byCurrency.values()].toSorted((a, b) => b.length - a.length);
    const base = market.currencySettings?.baseCurrency.currencyCode;
    const inBase = base === undefined ? mostUsed : byCurrency.get(base);
    const [best] = (inBase ?? regions).toSorted((a, b) => marketsOf(a) - marketsOf(b));
    if (!best) return [];
    const { id } = market;
    const countries = regions.map(({ code }) => code).filter((code) => winners.get(code) === id);
    return [
      {
        id,
        country: best.code,
        currency: best.currency.currencyCode,
        countries: countries.toSorted(),
        isFallback: backup !== undefined && winners.get(backup) === id,
      },
    ];
  });
}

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
  const { backupRegion } = await graphql<{ backupRegion: { code?: string } | null }>(BACKUP_REGION);
  const markets = chooseCountries(activeMarkets, backupRegion?.code);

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
  const plan = limitMetafields({
    locale,
    translations,
    publicationId: onlineStore.id,
    markets,
    metafields: usable,
    priceLists: priceLists.flatMap((list) =>
      // The other catalogs have prices for companies, and no shopper sees them.
      list.catalog?.__typename === "MarketCatalog" ? [{ ...list, catalog: list.catalog }] : [],
    ),
  });

  const leftOut = [
    activeMarkets.length - markets.length,
    usable.length - plan.metafields.length,
  ] as const;
  if (leftOut.some((count) => count > 0)) {
    log(`leaves out ${leftOut[0]} markets and ${leftOut[1]} metafields`);
  }
  return plan;
}
