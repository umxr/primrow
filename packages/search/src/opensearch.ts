import { setTimeout as sleep } from "node:timers/promises";
import { type API, Client, errors } from "@opensearch-project/opensearch";
import type { Locale, ShopperContext, StoreId, ValueGroup } from "@primrow/core";
import {
  type ByLocale,
  DOCUMENT_VERSION,
  fromField,
  isFieldName,
  MAX_EXACT_LENGTH,
  nameOf,
  type ProductDocument,
  pair,
  SCOPES,
  toField,
} from "./document.ts";
import {
  type Countable,
  type FilterCounts,
  type IndexWrite,
  type InTurn,
  type ListQuery,
  type ListRules,
  type NamedFilter,
  type ProductCard,
  type Refusal,
  type RuleMark,
  type SearchEngine,
  SearchEngineError,
  type SearchQuery,
  SearchRefusedError,
  type SearchResult,
  type StoreIndexes,
} from "./engine.ts";
import {
  type Answers,
  countFilters,
  type Labels,
  labelledName,
  labelSearch,
} from "./opensearch-counts.ts";
import {
  expandGroups,
  filterQueries,
  isInIds,
  keyOf,
  targetQueries,
} from "./opensearch-filters.ts";
import {
  hasLevels,
  leveledQueries,
  type Matches,
  matchingQueries,
  type WordMatches,
} from "./opensearch-rules.ts";
import {
  ANALYSIS,
  MAX_WORDS_WITH_TWO_ERRORS,
  phraseQueries,
  type Query,
  type StartOrder,
  textTemplates,
  typeQueries,
  wordQueries,
} from "./opensearch-words.ts";
import { canHaveError, wordsOf } from "./words.ts";

export interface OpenSearchOptions {
  url: string;
  requestTimeoutMs?: number;
}

/**
 * For a change of the indexes. The engine itself stops such a change after 30 seconds, so it does
 * not happen after the indexer stopped to wait. Only an indexer that lost its lock can leave an
 * empty index of a deleted store.
 */
const CHANGE = { requestTimeout: 65_000 };
/** The indexer can send these requests again at any time. */
const TRANSFER = { requestTimeout: 20_000 };
/**
 * The engine does only some searches at the same time, so more connections do not make it faster. A
 * sudden crowd of shoppers would open hundreds of them, and the engine refuses some of these.
 */
const MAX_CONNECTIONS = 64;
/**
 * How long a search waits before each new try when the engine is too busy. The memory of the engine
 * can be full for some milliseconds, for example while it writes a product with 2,048 variants. It
 * then refuses the searches of all stores, although most of this memory is free after a cleanup.
 */
const BUSY_WAITS_MS = [50, 100, 200];
/** The texts of the filter values change rarely, and a change must be visible in 10 seconds. */
const LABELS_MS = 5000;
const MAX_LABELS = 1000;
/** The engine has a limit of 100 MB, and a large request uses much of its memory. */
const MAX_REQUEST_LENGTH = 10_000_000;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const STORE_ID = new RegExp(`^${UUID}$`);
const INDEX_NAME = new RegExp(`^primrow-(${UUID})-\\d+$`);

/** Refuses "*" and a list of names, because the engine then searches in more than one store. */
function aliasOf(storeId: StoreId): string {
  if (!STORE_ID.test(storeId)) throw new Error("The ID of the store is not valid");
  return `primrow-${storeId}`;
}

/**
 * An index of a different version does not have this name, so its searches fail. Without this, they
 * give only a part of the products, because the index misses some fields.
 */
const searchAliasOf = (storeId: StoreId) => `${aliasOf(storeId)}-v${DOCUMENT_VERSION}`;

/**
 * The engine makes a missing index when a write uses its name, but not when a write needs an alias.
 * A slow server thus cannot make an index again after a different server deleted it.
 */
const writeAliasOf = (index: string) => `${index}-write`;

/** One search gives so many values of all options together. */
const OPTION_PAGE = 1000;
/** A store has only some options, and each search skips the other values of the last one. */
const MAX_OPTION_PAGES = 20;

const EXACT = { type: "keyword", ignore_above: MAX_EXACT_LENGTH } as const;
const BY_NAME = { type: "object", dynamic: true } as const;
const VARIANT_VALUES = { properties: { options: EXACT, prices: BY_NAME } };
const LIMITED_VALUES = {
  properties: { ...VARIANT_VALUES.properties, lowest: BY_NAME, highest: BY_NAME },
};
const NUMBER_FIELDS = [
  "numbers.*",
  ...SCOPES.flatMap((scope) => [
    ...["prices", "lowest", "highest"].map((field) => `${scope}.${field}.*`),
    `choices.${scope}.prices.*`,
  ]),
  "variants.prices.*",
];
/** The answer of a search is slow when the engine must read past these fields. */
const NOT_IN_SOURCE = [
  "types",
  ...SCOPES,
  "choices",
  "variants",
  "labels",
  "metafields",
  "numbers",
];

const newIndex = (defaultLocale: Locale): API.Indices_Create_RequestBody => ({
  settings: {
    analysis: ANALYSIS,
    number_of_shards: 1,
    // One server has no place for a copy. With more servers, each index has one copy.
    auto_expand_replicas: "0-1",
    // Nobody searches the index before `makeLive` changes this, and a refresh each second makes a
    // build slower.
    refresh_interval: "-1",
    // How long a deletion can refuse an older write.
    gc_deletes: "1h",
    // A product can have 2,048 variants. With the default of 10,000, they take the place of its
    // collections, and the engine refuses the product.
    mapping: {
      nested_objects: { limit: 15_000 },
      // The engine refuses a product that needs one more field. Each metafield has its own field.
      total_fields: { limit: 5_000 },
    },
  },
  mappings: {
    _meta: { version: DOCUMENT_VERSION, defaultLocale },
    // An index from before a new version of the document ignores the new fields.
    dynamic: false,
    // Without this, a title such as "2026-01-01" makes a date field, which refuses other titles.
    date_detection: false,
    dynamic_templates: [
      ...textTemplates(defaultLocale),
      ...NUMBER_FIELDS.map((path) => ({
        [path]: { path_match: path, mapping: { type: "double" as const } },
      })),
      ...["types.*", "metafields.*", "labels.*"].map((path) => ({
        [path]: { path_match: path, mapping: EXACT },
      })),
    ],
    _source: { excludes: NOT_IN_SOURCE },
    properties: {
      id: { type: "keyword" },
      // Only the dynamic objects get new fields. This one gets a field for each text field and locale.
      text: { type: "object", dynamic: true },
      types: BY_NAME,
      publishedIn: { type: "keyword" },
      available: { type: "boolean" },
      manyChoices: { type: "boolean" },
      vendor: EXACT,
      productType: EXACT,
      tags: EXACT,
      metafields: BY_NAME,
      numbers: BY_NAME,
      labels: BY_NAME,
      every: LIMITED_VALUES,
      buyable: LIMITED_VALUES,
      collections: {
        type: "nested",
        properties: { id: { type: "keyword" }, rank: { type: "long" } },
      },
      choices: {
        type: "nested",
        properties: { option: EXACT, every: VARIANT_VALUES, buyable: VARIANT_VALUES },
      },
      variants: {
        type: "nested",
        properties: { options: EXACT, available: { type: "boolean" }, prices: BY_NAME },
      },
    },
  },
});

const localesOf = (locale: Locale) => (isFieldName(locale) ? ["default", locale] : ["default"]);

/** The engine leaves out an empty list. */
type CardSource = Pick<ProductDocument, "vendor" | "available" | "card"> &
  Partial<Pick<ProductDocument, "prices">>;
/** Without these limits, the engine also sends all descriptions, options and metafields. */
const cardFields = (locales: Locale[]) => [
  ...["vendor", "available", "prices.market", "prices.range", "card.image.url"],
  ...locales.flatMap((locale) =>
    ["title", "handle", "image.alt"].map((field) => `card.${field}.${locale}`),
  ),
];

function toCard(id: string, source: CardSource, { locale, market }: ShopperContext): ProductCard {
  const { vendor, available, card } = source;
  /** Ignores inherited names, because a request can contain a locale such as "constructor". */
  const translate = (texts: ByLocale<string> = {}) =>
    Object.hasOwn(texts, locale) ? texts[locale] : texts.default;
  const [title = "", handle, alt] = [card.title, card.handle, card.image?.alt].map(translate);
  const price = source.prices?.find((price) => price.market === market)?.range;
  return {
    id,
    ...(handle !== undefined && { handle }),
    title,
    ...(vendor !== undefined && { vendor }),
    ...(card.image && { image: { url: card.image.url, ...(alt !== undefined && { alt }) } }),
    available,
    ...(price && { price }),
  };
}

type SortOrder = Exclude<API.Search_RequestBody["sort"], unknown[] | undefined>;

type WordsQuery = ListQuery & Pick<SearchQuery, "synonyms">;

interface Order {
  sort: SortOrder;
  /** Products have levels only in the usual order of a list. The shopper selected the other ones. */
  isUsual: boolean;
}
const BY_WORDS: Order = { sort: "_score", isUsual: true };
const byPrice = (sort: "price_asc" | "price_desc", market: string): Order => ({
  sort: {
    [`every.lowest.${toField(market)}`]: {
      order: sort === "price_asc" ? "asc" : "desc",
      missing: "_last",
      // No product has a price in a market without this field.
      unmapped_type: "double",
    },
  },
  isUsual: false,
});

const NO_RULES: ListRules = { hide: [], pin: [], bury: [], boost: [] };

/** The engine refuses the content of the request, so the same request always fails. */
class RefusedError extends SearchEngineError {}
/** The engine has too much work or too little memory now, so the same request can operate later. */
class BusyError extends SearchEngineError {}
const isRefusal = (status: number | undefined) => status === 400 || status === 413;

/** Gives the body of the answer. */
async function send<T>(request: Promise<{ body: T }>): Promise<T> {
  try {
    return (await request).body;
  } catch (error) {
    if (!(error instanceof errors.ResponseError)) {
      throw new SearchEngineError((error as Error).name);
    }
    const { statusCode, body } = error;
    const code = body?.error?.type ?? `status ${statusCode}`;
    if (statusCode === 429) throw new BusyError(code);
    throw isRefusal(statusCode) ? new RefusedError(code) : new SearchEngineError(code);
  }
}

export function createOpenSearchEngine({
  url,
  requestTimeoutMs = 2000,
}: OpenSearchOptions): SearchEngine {
  const client = new Client({
    node: url,
    requestTimeout: requestTimeoutMs,
    maxRetries: 0,
    agent: { maxSockets: MAX_CONNECTIONS },
  });

  /** The engine does all of the actions or none. */
  const changeAliases = (actions: object[]) =>
    send(client.indices.updateAliases({ body: { actions } }, CHANGE));

  async function deleteIndexes(storeId: StoreId, indexes: readonly string[], live?: string) {
    await changeAliases([
      // It changes nothing, but it fails when the live index does not exist. The caller then has old
      // data, and one of the other indexes can be the live one.
      ...(live ? [{ add: { index: live, alias: aliasOf(storeId) } }] : []),
      ...indexes.map((index) => ({ remove_index: { index } })),
    ]);
  }

  /** The time when a request that arrives now must have its answer. */
  const deadline = () => performance.now() + requestTimeoutMs;

  /** All searches for one request of a shopper. Together they have the time of one request. */
  interface Shopper {
    storeId: StoreId;
    inTurn: InTurn;
    until: number;
  }
  const shopperOf = (storeId: StoreId, inTurn: InTurn = (search) => search()): Shopper => ({
    storeId,
    inTurn,
    until: deadline(),
  });

  const find = ({ storeId, inTurn, until }: Shopper, body: API.Search_RequestBody) =>
    // A search keeps its turn while it waits, so a busy engine does not get more searches.
    inTurn(async () => {
      for (let tries = 0; ; tries++) {
        const leftMs = until - performance.now();
        if (leftMs <= 0) throw new SearchEngineError("TimeoutError");
        const request = client.search({ index: searchAliasOf(storeId), body });
        // The time limit of the client starts only when the request gets a connection.
        const timer = setTimeout(() => request.abort(), leftMs);
        try {
          return await send(request).finally(() => clearTimeout(timer));
        } catch (error) {
          const waitMs = BUSY_WAITS_MS[tries];
          const canTryAgain = waitMs !== undefined && performance.now() + waitMs < until;
          if (!(error instanceof BusyError && canTryAgain)) throw error;
          await sleep(waitMs);
        }
      }
    });

  const labels = new Map<string, { labels: Labels; until: number }>();
  /**
   * Gives the texts of the values of a filter in a language. A shopper never waits for the search of
   * a different shopper, because that one can wait long for its turn.
   */
  async function readLabels(shopper: Shopper, one: Countable, locale: Locale) {
    const search = isFieldName(locale) ? labelSearch(one, locale) : undefined;
    if (!search) return undefined;
    const key = JSON.stringify([shopper.storeId, locale, labelledName(one)]);
    const known = labels.get(key);
    if (known && known.until > performance.now()) return known.labels;
    const { aggregations = {} } = await find(shopper, search.body);
    const found = search.read(aggregations as Answers);
    labels.delete(key);
    labels.set(key, { labels: found, until: performance.now() + LABELS_MS });
    if (labels.size > MAX_LABELS) labels.delete(labels.keys().next().value as string);
    return found;
  }

  /** Puts the texts of the language into the counts. */
  function translate(
    one: Countable,
    counts: FilterCounts,
    locale: Locale,
    groups: ValueGroup[] = [],
    texts?: Labels,
  ): FilterCounts {
    const names = new Map(
      groups.flatMap(({ value, labels = {} }) => {
        const name = Object.hasOwn(labels, locale) ? labels[locale] : undefined;
        return name === undefined ? [] : [[value, name]];
      }),
    );
    return {
      ...(one.by === "option" && { label: texts?.get(undefined) ?? one.name }),
      ...counts,
      ...(counts.values && {
        values: counts.values.map(({ value, count }) => ({
          value,
          label: names.get(value) ?? texts?.get(value) ?? value,
          count,
        })),
      }),
    };
  }

  const isPublished = (market: string): Query => ({ term: { publishedIn: { value: market } } });

  /** Counts the products that match all of these queries. */
  async function count(
    shopper: Shopper,
    { locale, market, filters = [], counts = [], groups = [], rules = NO_RULES }: ListQuery,
    matches: Matches,
  ): Promise<Pick<SearchResult, "counts">> {
    if (counts.length === 0) return {};
    const list = [isPublished(market), ...matchingQueries(matches, rules)];
    const [counted, texts] = await Promise.all([
      countFilters({ list, filters, market, counts, groups }, async (body) => {
        const { aggregations = {} } = await find(shopper, body);
        return aggregations as Answers;
      }),
      Promise.all(counts.map((one) => readLabels(shopper, one, locale))),
    ]);
    return {
      counts: counts.map((one, place) => {
        const own = groups.find(({ filter }) => keyOf(filter) === keyOf(one))?.groups;
        return translate(one, counted[place] ?? {}, locale, own, texts[place]);
      }),
    };
  }

  /** Gives one page of the products that match all of these queries, without the counts. */
  async function list(
    shopper: Shopper,
    { locale, market, filters = [], groups = [], rules = NO_RULES, page = 1, limit }: ListQuery,
    matches: Matches,
    { sort, isUsual }: Order,
    { withTotal = true } = {},
  ): Promise<SearchResult> {
    const isLeveled = isUsual && hasLevels(rules);
    const {
      filter,
      minimum_should_match = 0,
      ...queries
    } = isLeveled
      ? leveledQueries(matches, rules)
      : { filter: [], must: matchingQueries(matches, rules), should: matches.better ?? [] };
    const orders = new Set<SortOrder>([...(isLeveled ? ["_score"] : []), sort]);
    const body: API.Search_RequestBody = {
      from: (page - 1) * limit,
      size: limit,
      _source: cardFields(localesOf(locale)),
      track_total_hits: withTotal,
      // The ID is last, so that two products never have the same place.
      sort: [...orders, { id: "asc" }],
      query: {
        bool: {
          ...queries,
          minimum_should_match,
          filter: [
            isPublished(market),
            ...filterQueries(expandGroups(filters, groups), market),
            ...filter,
          ],
        },
      },
    };
    const { hits } = await find(shopper, body);
    const { total = 0 } = hits;
    return {
      products: hits.hits.map(({ _id = "", _source }) =>
        toCard(_id, _source as CardSource, { locale, market }),
      ),
      total: typeof total === "number" ? total : total.value,
    };
  }

  /** Gives the page and the counts at the same time. */
  async function listAndCount(
    shopper: Shopper,
    query: ListQuery,
    matches: Matches,
    order: Order,
    options?: { withTotal: boolean },
  ): Promise<SearchResult> {
    const [page, counted] = await Promise.all([
      list(shopper, query, matches, order, options),
      count(shopper, query, matches),
    ]);
    return { ...page, ...counted };
  }

  /** The words of the shopper are more important than the synonyms, if the engine refuses both. */
  async function findWords(
    shopper: Shopper,
    text: string,
    { synonyms: all, ...query }: WordsQuery,
    order: Order,
    options?: { isBrief: boolean },
  ): Promise<SearchResult> {
    const { needed } = wordsOf(text, query.locale);
    // Without a synonym in this search, a second one is the same and gets the same refusal.
    const isUseful = all?.split(needed, query.locale).some(({ synonyms }) => synonyms.length > 0);
    const synonyms = isUseful ? all : undefined;
    try {
      return await findBestWords(shopper, text, { ...query, synonyms }, order, options);
    } catch (error) {
      if (!(error instanceof RefusedError)) throw error;
      if (!synonyms) throw new SearchRefusedError(error.code);
      return findWords(shopper, text, query, order, options);
    }
  }

  /**
   * Accepts typing errors only when no product has the exact words. When no product has all words,
   * the answer has the products with the most words.
   */
  async function findBestWords(
    shopper: Shopper,
    text: string,
    { synonyms, ...query }: WordsQuery,
    order: Order,
    { isBrief = false } = {},
  ): Promise<SearchResult> {
    const { needed, small } = wordsOf(text, query.locale);
    const locales = localesOf(query.locale);
    const smallWords = wordQueries(
      small.map((word) => ({ word, isLast: false })),
      locales,
    );
    // The autocomplete does not need this order, and must be fast.
    const usualOrder = isBrief ? "mixed" : "after";
    const matchesWith = (withErrors: boolean, starts: StartOrder = usualOrder): WordMatches => ({
      words: phraseQueries(needed, query.locale, locales, synonyms, { withErrors, starts }),
      better: [...smallWords, ...typeQueries(needed, query.locale, locales, { withErrors })],
    });
    const options = { withTotal: !isBrief };
    // A pinned product tells nothing about the words, because it does not need them.
    const isFound = ({ total, products }: SearchResult) =>
      Math.max(total, products.length) > (query.rules?.pin.length ?? 0);
    const exactMatches = matchesWith(false);
    const exact = await list(shopper, query, exactMatches, order, options);
    const other = isFound(exact) ? undefined : await findOther();
    // The counts come last, so that only the correct words need them.
    return other ?? { ...exact, ...(await count(shopper, query, exactMatches)) };

    /** The engine knows the text, but a long text has too many similar words. */
    function ignoreRefusal(error: unknown) {
      if (!(error instanceof RefusedError) || synonyms) throw error;
      return undefined;
    }

    /** Gives undefined when the engine refuses the words. */
    function listWith(matches: Matches) {
      return listAndCount(shopper, query, matches, order, options).catch(ignoreRefusal);
    }

    /** In a partial answer, the last word must not be more important than the others. */
    async function countWords(withErrors: boolean) {
      const matches = matchesWith(withErrors, "weak");
      const most = await findMostWords(shopper, query.market, matches.words).catch(ignoreRefusal);
      return { matches, most: most ?? 0, isComplete: most === matches.words.length };
    }

    /**
     * Gives the products with typing errors or with the most words. Gives undefined when only the
     * filters or the rules exclude the products with the exact words.
     */
    async function findOther(): Promise<SearchResult | undefined> {
      const canHaveErrors = needed.some(({ word }) => canHaveError(word));
      const similarMatches = canHaveErrors ? matchesWith(true) : undefined;
      // The number of words is of no use here, and the autocomplete must be fast.
      if (isBrief && !query.rules) return similarMatches && listWith(similarMatches);

      // The words of a short text can have two errors, and the engine needs much time to find them.
      // Most of these texts have a product with all words, so the count is only for the others.
      const isShort = needed.length <= MAX_WORDS_WITH_TWO_ERRORS;
      const [exactCount, longCount] = await Promise.all([
        countWords(false),
        similarMatches && !isShort ? countWords(true) : undefined,
      ]);
      if (exactCount.isComplete) return undefined;
      const similar = similarMatches && isShort ? await listWith(similarMatches) : undefined;
      if (similar && isFound(similar)) return similar;
      const similarCount = longCount ?? (similarMatches && (await countWords(true)));
      // Without a product, a filter excludes them all, and the counts tell which one.
      if (similarCount?.isComplete) {
        const result = similar ?? (similarMatches && (await listWith(similarMatches)));
        if (result) return result;
      }
      if (isBrief) return undefined;

      const partial = [exactCount, ...(similarCount ? [similarCount] : [])]
        .filter(({ most, isComplete }) => most > 0 && !isComplete)
        // For the same number of words, the exact ones are better and stay first.
        .sort((one, other) => other.most - one.most);
      for (const { matches, most } of partial) {
        const words = [{ bool: { should: matches.words, minimum_should_match: most } }];
        const result = await listWith({ ...matches, words });
        // The next words are for a refusal of the engine.
        if (result) return { ...result, ...(result.total > 0 && { partial: true }) };
      }
      return undefined;
    }
  }

  /** Gives how many of the words the best product has, or 0 when each product has less than half. */
  async function findMostWords(shopper: Shopper, market: string, words: Query[]): Promise<number> {
    const { hits } = await find(shopper, {
      size: 1,
      _source: false,
      track_total_hits: false,
      query: {
        bool: {
          filter: isPublished(market),
          should: words.map((filter) => ({ constant_score: { filter, boost: 1 } })),
          minimum_should_match: Math.ceil(words.length / 2),
        },
      },
    });
    return Number(hits.hits[0]?._score ?? 0);
  }

  async function write(index: string, writes: readonly IndexWrite[]): Promise<Refusal[]> {
    const [first] = writes;
    if (!first) return [];
    const lines = writes.flatMap(({ id, revision, document }) => {
      const target = { _id: id, version: revision, version_type: "external_gte" };
      return document
        ? [JSON.stringify({ index: target }), JSON.stringify(document)]
        : [JSON.stringify({ delete: target })];
    });
    const length = lines.reduce((sum, line) => sum + line.length, 0);
    if (writes.length === 1 || length <= MAX_REQUEST_LENGTH) {
      try {
        return await writeLines(index, lines);
      } catch (error) {
        if (!(error instanceof RefusedError)) throw error;
        if (writes.length === 1) return [{ id: first.id, code: error.code }];
      }
    }
    // One document can make the engine refuse the full request. Two smaller requests find it.
    const middle = Math.floor(writes.length / 2);
    return [
      ...(await write(index, writes.slice(0, middle))),
      ...(await write(index, writes.slice(middle))),
    ];
  }

  async function writeLines(index: string, lines: string[]): Promise<Refusal[]> {
    const { items } = await send(
      client.bulk(
        // The client also accepts lines that are text, but its type does not tell it.
        { index: writeAliasOf(index), require_alias: true, body: lines as unknown as object[] },
        TRANSFER,
      ),
    );
    return items.flatMap((item) => {
      const result = item.index ?? item.delete;
      // The index already has newer data after a conflict.
      if (!result?.error || result.status === 409) return [];
      const code = result.error.type;
      if (!isRefusal(result.status)) throw new SearchEngineError(code);
      return [{ id: result._id ?? "", code }];
    });
  }

  /** The engine knows only the values with their options, and they are in the order of the alphabet. */
  async function listOptions(shopper: Shopper): Promise<{ names: string[]; partial?: true }> {
    const names = new Set<string>();
    let after: { option: string } | undefined;
    for (let page = 0; page < MAX_OPTION_PAGES; page++) {
      const sources = [{ option: { terms: { field: "every.options" } } }];
      const composite = { size: OPTION_PAGE, sources, ...(after && { after }) };
      const { aggregations = {} } = await find(shopper, {
        size: 0,
        track_total_hits: false,
        aggs: { options: { composite } } as API.Search_RequestBody["aggs"] & {},
      });
      const { buckets } = aggregations.options as unknown as { buckets: { key: typeof after }[] };
      const pairs = buckets.flatMap(({ key }) => key?.option ?? []);
      for (const one of pairs) names.add(nameOf(one));
      const last = pairs.at(-1);
      if (last === undefined || pairs.length < OPTION_PAGE) return { names: [...names] };
      // This is after each value of the last option.
      after = { option: pair(nameOf(last), "\u{10ffff}") };
    }
    return { names: [...names], partial: true };
  }

  /** Each metafield has its own field. */
  async function listFields({ storeId, inTurn }: Shopper) {
    const index = searchAliasOf(storeId);
    const answer = await inTurn(() => send(client.indices.getMapping({ index })));
    const [properties = {}] = Object.values(answer).map(({ mappings }) => mappings.properties);
    const namesOf = (field: "metafields" | "numbers") => {
      const { properties: own = {} } = properties[field] as { properties?: object };
      return Object.keys(own).map(fromField);
    };
    return { metafields: namesOf("metafields"), numbers: namesOf("numbers") };
  }

  return {
    async ping() {
      // The status "red" can come from one index without a place, and the other stores operate.
      const { body } = await client.cluster.health();
      if (!body.number_of_data_nodes) throw new Error("OpenSearch has no data node");
    },

    async countProcessors() {
      const query: API.Nodes_Info_Request = {
        node_id: "data:true",
        metric: ["os"],
        filter_path: "nodes.*.os.allocated_processors",
      };
      const { nodes = {} } = await send(client.nodes.info(query));
      return Object.values(nodes).reduce((sum, { os }) => sum + (os?.allocated_processors ?? 0), 0);
    },

    async search(storeId, { text, sort = "relevance", ...query }, inTurn) {
      const shopper = shopperOf(storeId, inTurn);
      const order = sort === "relevance" ? BY_WORDS : byPrice(sort, query.market);
      return text
        ? findWords(shopper, text, query, order)
        : listAndCount(shopper, query, {}, order);
    },

    async complete(storeId, { text, ...query }, inTurn) {
      const shopper = shopperOf(storeId, inTurn);
      const options = { isBrief: true };
      return (await findWords(shopper, text, query, BY_WORDS, options)).products;
    },

    listCollection(storeId, { collection, sort = "collection", ...query }, inTurn) {
      const isIn: Query = { term: { "collections.id": { value: collection } } };
      const rank: SortOrder = {
        "collections.rank": { order: "asc", nested: { path: "collections", filter: isIn } },
      };
      const order =
        sort === "collection" ? { sort: rank, isUsual: true } : byPrice(sort, query.market);
      const matches = { list: [{ nested: { path: "collections", query: isIn } }] };
      return listAndCount(shopperOf(storeId, inTurn), query, matches, order);
    },

    async markRules(storeId, { ids, rules }, inTurn) {
      const pins = new Set(rules.pin);
      const marks = new Map<string, RuleMark>(
        ids.filter((id) => pins.has(id)).map((id) => [id, "pin"]),
      );
      const others = ids.filter((id) => !pins.has(id));
      const should = (["bury", "boost"] as const).flatMap((mark): Query[] => {
        const queries = targetQueries(rules[mark]);
        // Without a query, the engine finds all products.
        return queries.length > 0 ? [{ bool: { should: queries, _name: mark } }] : [];
      });
      if (others.length === 0 || should.length === 0) return marks;
      const { hits } = await find(shopperOf(storeId, inTurn), {
        size: others.length,
        _source: false,
        track_total_hits: false,
        query: { bool: { filter: [isInIds(others)], should, minimum_should_match: 1 } },
      });
      for (const { _id = "", matched_queries = [] } of hits.hits) {
        // The type also permits scores, which this search does not ask for.
        const names = Object.values(matched_queries);
        marks.set(_id, names.includes("bury") ? "bury" : "boost");
      }
      return marks;
    },

    async listFilters(storeId, inTurn) {
      const shopper = shopperOf(storeId, inTurn);
      const [{ names, ...partial }, { metafields, numbers }] = await Promise.all([
        listOptions(shopper),
        listFields(shopper),
      ]);
      const toFilters = (by: NamedFilter["by"], names: string[]) =>
        names.toSorted().map((name): NamedFilter => ({ by, name }));
      const filters = [
        ...toFilters("option", names),
        ...toFilters("metafield", metafields),
        ...toFilters("number", numbers),
      ];
      return { filters, ...partial };
    },

    async requestRebuild(storeId) {
      const body = { _meta: { version: 0 } };
      await send(client.indices.putMapping({ index: aliasOf(storeId), body }, CHANGE));
    },

    async readIndexes(storeId) {
      const body = await send(
        client.indices.get(
          {
            index: storeId ? `${aliasOf(storeId)}-*` : "primrow-*",
            filter_path: ["*.aliases", "*.mappings._meta"],
          },
          TRANSFER,
        ),
      );
      const stores = new Map<StoreId, StoreIndexes>();
      for (const [name, { aliases, mappings }] of Object.entries(body)) {
        const owner = INDEX_NAME.exec(name)?.[1] as StoreId | undefined;
        if (!owner) continue;
        const indexes = stores.get(owner) ?? { others: [] };
        if (aliases?.[aliasOf(owner)]) {
          const { version = 0, defaultLocale } = mappings?._meta ?? {};
          indexes.live = {
            name,
            version: Number(version),
            ...(defaultLocale !== undefined && { defaultLocale: String(defaultLocale) }),
          };
        } else {
          indexes.others.push(name);
        }
        stores.set(owner, indexes);
      }
      return stores;
    },

    async listDamagedIndexes() {
      const query = { index: "primrow-*", h: ["index", "health"], format: "json" as const };
      const rows = await send(client.cat.indices(query, TRANSFER));
      return rows.flatMap(({ index, health }) => (index && health === "red" ? [index] : []));
    },

    async createIndex(storeId, defaultLocale) {
      const index = `${aliasOf(storeId)}-${Date.now()}`;
      const body = { ...newIndex(defaultLocale), aliases: { [writeAliasOf(index)]: {} } };
      const result = await send(client.indices.create({ index, body }, CHANGE));
      // The index exists, but the engine has no space for its data. The next build deletes it.
      if (!result.shards_acknowledged) throw new SearchEngineError("no_active_shard");
      return index;
    },

    write,

    async makeLive(storeId, index, previous) {
      const alias = aliasOf(storeId);
      // Without this setting, the first search after 30 quiet seconds waits for a refresh.
      const body = { index: { refresh_interval: "1s" } };
      await send(client.indices.putSettings({ index, body }, CHANGE));
      await send(client.indices.refresh({ index }, CHANGE));
      await changeAliases([
        { add: { index, alias } },
        { add: { index, alias: searchAliasOf(storeId) } },
        ...(previous
          ? [
              // Fails when a different server already replaced the previous index.
              { remove: { index: previous, alias, must_exist: true } },
              // An index of a different version does not have this name.
              { remove: { index: previous, alias: searchAliasOf(storeId), must_exist: false } },
            ]
          : []),
      ]);
      // A deletion in the same request makes searches fail for some milliseconds, because the engine
      // closes the previous index before the searches know the new one.
      if (previous) await deleteIndexes(storeId, [previous], index);
    },

    deleteIndexes,

    async close() {
      await client.close();
    },
  };
}
