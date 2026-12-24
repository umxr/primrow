import { type API, Client, errors } from "@opensearch-project/opensearch";
import type { Locale, ShopperContext, StoreId } from "@primrow/core";
import {
  type ByLocale,
  DOCUMENT_VERSION,
  isFieldName,
  type ProductDocument,
  toField,
} from "./document.ts";
import {
  type IndexWrite,
  type ListQuery,
  type ProductCard,
  type Refusal,
  type SearchEngine,
  SearchEngineError,
  SearchRefusedError,
  type SearchResult,
  type StoreIndexes,
} from "./engine.ts";
import { filterQueries } from "./opensearch-filters.ts";
import { ANALYSIS, type Query, textTemplates, wordQueries } from "./opensearch-words.ts";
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

const EXACT = { type: "keyword", ignore_above: 1024 } as const;

const newIndex = (defaultLocale: Locale): API.Indices_Create_RequestBody => ({
  settings: {
    analysis: ANALYSIS,
    number_of_shards: 1,
    // One server has no place for a copy. With more servers, each index has one copy.
    auto_expand_replicas: "0-1",
    // Without this setting, the first search after 30 quiet seconds waits for a refresh.
    refresh_interval: "1s",
    // How long a deletion can refuse an older write.
    gc_deletes: "1h",
    // A product can have 2,048 variants. With the default of 10,000, they take the place of its
    // collections, and the engine refuses the product.
    mapping: {
      nested_objects: { limit: 15_000 },
      // The engine refuses a product that needs one more field. A merchant can have hundreds of
      // number metafields.
      total_fields: { limit: 3_000 },
    },
  },
  mappings: {
    _meta: { version: DOCUMENT_VERSION },
    // An index from before a new version of the document ignores the new fields.
    dynamic: false,
    // Without this, a title such as "2026-01-01" makes a date field, which refuses other titles.
    date_detection: false,
    dynamic_templates: [
      ...textTemplates(defaultLocale),
      ...["numbers.*", "lowest.*", "variants.prices.*"].map((path) => ({
        [path]: { path_match: path, mapping: { type: "double" as const } },
      })),
    ],
    // Only the filters need the variants, and an answer is slow when it must read past them.
    _source: { excludes: ["variants"] },
    properties: {
      id: { type: "keyword" },
      // Only the dynamic objects get new fields. This one gets a field for each text field and locale.
      text: { type: "object", dynamic: true },
      publishedIn: { type: "keyword" },
      available: { type: "boolean" },
      vendor: EXACT,
      productType: EXACT,
      tags: EXACT,
      options: EXACT,
      metafields: EXACT,
      numbers: { type: "object", dynamic: true },
      lowest: { type: "object", dynamic: true },
      collections: {
        type: "nested",
        properties: { id: { type: "keyword" }, rank: { type: "long" } },
      },
      variants: {
        type: "nested",
        properties: {
          options: EXACT,
          available: { type: "boolean" },
          prices: { type: "object", dynamic: true },
        },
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

const byPrice = (sort: "price_asc" | "price_desc", market: string): SortOrder => ({
  [`lowest.${toField(market)}`]: {
    order: sort === "price_asc" ? "asc" : "desc",
    missing: "_last",
    // No product has a price in a market without this field.
    unmapped_type: "double",
  },
});

/** The engine refuses the content of the request, so the same request always fails. */
class RefusedError extends SearchEngineError {}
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

  /** Gives one page of the products that match all of these queries. */
  async function list(
    storeId: StoreId,
    { locale, market, filters = [], page = 1, limit }: ListQuery,
    { must, should = [] }: { must: Query[]; should?: Query[] },
    order: SortOrder,
    { until = deadline(), withTotal = true } = {},
  ): Promise<SearchResult> {
    const request = client.search({
      index: searchAliasOf(storeId),
      body: {
        from: (page - 1) * limit,
        size: limit,
        _source: cardFields(localesOf(locale)),
        track_total_hits: withTotal,
        // The ID is last, so that two products never have the same place.
        sort: [order, { id: "asc" }],
        query: {
          bool: {
            filter: [
              { term: { publishedIn: { value: market } } },
              ...filterQueries(filters, market),
            ],
            must,
            should,
          },
        },
      },
    });
    // The time limit of the client starts only when the request gets a connection.
    const timer = setTimeout(() => request.abort(), until - performance.now());
    const { hits } = await send(request).finally(() => clearTimeout(timer));
    const { total = 0 } = hits;
    return {
      products: hits.hits.map(({ _id = "", _source }) =>
        toCard(_id, _source as CardSource, { locale, market }),
      ),
      total: typeof total === "number" ? total : total.value,
    };
  }

  /** Accepts typing errors only when no product has the exact words. */
  async function findWords(
    storeId: StoreId,
    text: string,
    query: ListQuery,
    order: SortOrder,
    { isIncomplete = false } = {},
  ): Promise<SearchResult> {
    const { needed, small } = wordsOf(text, query.locale);
    const locales = localesOf(query.locale);
    const should = wordQueries(
      small.map((word) => ({ word, isLast: false })),
      locales,
    );
    // Both searches together have the time of one request.
    const until = deadline();
    const wordsWith = (withErrors: boolean) =>
      wordQueries(needed, locales, { isIncomplete, withErrors });
    const find = (withErrors: boolean) => {
      const queries = { must: wordsWith(withErrors), should };
      return list(storeId, query, queries, order, { until, withTotal: !isIncomplete });
    };
    const exact = await find(false).catch((error) => {
      throw error instanceof RefusedError ? new SearchRefusedError(error.code) : error;
    });
    const isFound = exact.total > 0 || exact.products.length > 0;
    if (isFound || !needed.some(({ word }) => canHaveError(word))) return exact;
    if (query.filters?.length) {
      // Only the filters can be the reason that there is no product. The words are then correct.
      const one = { ...query, filters: [], page: 1, limit: 1 };
      const options = { until, withTotal: false };
      const unfiltered = await list(storeId, one, { must: wordsWith(false) }, order, options);
      if (unfiltered.products.length > 0) return exact;
    }
    return find(true).catch((error) => {
      // The engine knows the text, but a long text has too many similar words.
      if (error instanceof RefusedError) return exact;
      throw error;
    });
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

    async search(storeId, { text, sort = "relevance", ...query }) {
      const order = sort === "relevance" ? "_score" : byPrice(sort, query.market);
      return text
        ? findWords(storeId, text, query, order)
        : list(storeId, query, { must: [] }, order);
    },

    async complete(storeId, { text, ...query }) {
      const options = { isIncomplete: true };
      return (await findWords(storeId, text, query, "_score", options)).products;
    },

    listCollection(storeId, { collection, sort = "collection", ...query }) {
      const isIn: Query = { term: { "collections.id": { value: collection } } };
      const byRank: SortOrder = {
        "collections.rank": { order: "asc", nested: { path: "collections", filter: isIn } },
      };
      const order = sort === "collection" ? byRank : byPrice(sort, query.market);
      const must = [{ nested: { path: "collections", query: isIn } }];
      return list(storeId, query, { must }, order);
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
          indexes.live = { name, version: Number(mappings?._meta?.version ?? 0) };
        } else {
          indexes.others.push(name);
        }
        stores.set(owner, indexes);
      }
      return stores;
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
