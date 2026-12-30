import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { lockInTransaction } from "./lock.ts";
import { readMarkets } from "./markets.ts";
import type {
  Collection,
  Locale,
  Market,
  Product,
  ShopperCollection,
  ShopperContext,
  ShopperProduct,
  StoreId,
} from "./model.ts";
import { placeItems } from "./positions.ts";
import {
  checkCollection,
  checkProduct,
  collectionForShopper,
  productForShopper,
} from "./shopper.ts";
import { inTransaction } from "./transaction.ts";

/** With a client, `createStore` and `deleteStore` are part of the transaction of that client. */
export interface Catalog {
  createStore(store: { defaultLocale: Locale }, client?: PoolClient): Promise<StoreId>;
  /**
   * Deletes the store and all its data. The database then deletes the people who have no other store.
   * You can repeat it.
   */
  deleteStore(storeId: StoreId, client?: PoolClient): Promise<void>;
  listStores(): Promise<{ id: StoreId; defaultLocale: Locale }[]>;
  /** For the search index. The stores that `forgetDeletedStore` did not remove from this list. */
  listDeletedStores(): Promise<StoreId[]>;
  forgetDeletedStore(storeId: StoreId): Promise<void>;
  /** The stores that have changed products. The store that waits for the longest time is first. */
  listChangedStores(): Promise<StoreId[]>;
  /**
   * For the operator. Gives each store with the number of seconds that its oldest change waits for the
   * search index, or null without a change.
   */
  readIndexDelays(): Promise<Map<StoreId, number | null>>;
  /**
   * The only access to the data of a store, so that no operation can omit the store. With a client,
   * all operations use its connection, and the caller must open a transaction for a save or a removal.
   */
  forStore(storeId: StoreId, client?: PoolClient): StoreCatalog;
}

/** What the search index needs to know about one product. */
export interface ProductState {
  id: string;
  /** A later save or removal of the product, or a later place in a collection, has a higher number. */
  revision: number;
  /** Each text of the product has it. */
  defaultLocale: Locale;
  /** A different one after a merchant changed it, until the import saves the product again. */
  storeLocale: Locale;
  /** Null when the store removed the product. */
  product: Product | null;
  /** The collections of the product. In each collection, the product with the lowest rank is first. */
  collections: { id: string; rank: number }[];
}

/** The title of an item is in its default language. */
export interface CollectionSummary {
  id: string;
  title: string;
  /** Includes drafts and products that do not exist yet. */
  products: number;
}

export interface ProductSummary {
  id: string;
  title: string;
  /** The first image. */
  image?: { url: string };
  /** False when no market has the product, for example for a draft. */
  isPublished: boolean;
}

/**
 * Each save adds the item, or replaces the whole item that has the same ID. You can repeat it.
 * It rejects a text that does not have the default locale of the store at that time.
 */
export interface StoreCatalog {
  /** Gives undefined when the store does not exist. */
  readDefaultLocale(): Promise<Locale | undefined>;
  /** Tells if the operator of the server stopped Primrow for this store. */
  isStopped(): Promise<boolean>;
  /**
   * Changes only the items of the next saves. The others keep the previous default locale, because
   * their texts possibly do not have the new one.
   */
  changeDefaultLocale(locale: Locale): Promise<void>;
  /**
   * Replaces the list of markets. The shoppers from a country without a market get the market of the
   * `fallback` country. A market that is not in the list stays until `removeNotSavedSince`.
   */
  saveMarkets(markets: readonly Market[], fallback?: string): Promise<void>;
  /**
   * Tells that `saveProducts` saved all products after `saveMarkets`. Only then, and when the search
   * index also has the products, do the shoppers go to a new market.
   */
  completeMarkets(): Promise<void>;
  /**
   * Saves all of the products or none. The markets must exist. The number of queries does not
   * depend on the number of products, so an import must save many products in each call.
   */
  saveProducts(products: readonly Product[]): Promise<void>;
  /**
   * Saves all of the collections or none, also with a fixed number of queries. Only the products that
   * come, go or move are changes for the search index.
   */
  saveCollections(collections: readonly Collection[]): Promise<void>;
  /**
   * Removes each market, product and collection that had no save since this time. The time must come
   * from the clock of the database, because each save uses that clock.
   */
  removeNotSavedSince(time: Date): Promise<void>;
  /** Does nothing for an ID that does not exist. */
  removeProducts(ids: readonly string[]): Promise<void>;
  /** Does nothing for an ID that does not exist. */
  removeCollections(ids: readonly string[]): Promise<void>;

  /** For the merchant: includes drafts, and gives all locales and markets. */
  listProductIds(): Promise<string[]>;
  /** For the merchant. Gives the products in the order of the IDs, without the IDs that do not exist. */
  readProductsForMerchant(ids: readonly string[]): Promise<Product[]>;
  /** For the merchant. The product IDs include drafts and products that do not exist yet. */
  readCollectionForMerchant(id: string): Promise<Collection | undefined>;
  /**
   * For the merchant. Gives one page of the collections with this text in the title, in the order of
   * the titles, and only those with one of the IDs. The first page is 1. The total is for all pages.
   */
  findCollections(query: {
    text?: string | undefined;
    ids?: readonly string[] | undefined;
    page: number;
    limit: number;
  }): Promise<{ collections: CollectionSummary[]; total: number }>;
  /**
   * For the merchant: includes drafts. Gives the products in the order of the IDs, without the IDs
   * that do not exist.
   */
  nameProducts(ids: readonly string[]): Promise<ProductSummary[]>;

  /**
   * For the search index. Gives the next products after this ID, in the order of the IDs, and an
   * empty list after the last one.
   */
  readProductsAfter(id: string): Promise<ProductState[]>;
  /**
   * For the search index. Gives the oldest changes that `forgetChanges` did not remove, or only the
   * ones after this revision. A save that is active can later add a change with a lower revision, so
   * a caller must also read without a revision again.
   */
  readChangedProducts(after?: number): Promise<ProductState[]>;
  /** Keeps the change of a product that changed again. */
  forgetChanges(changes: readonly Pick<ProductState, "revision">[]): Promise<void>;

  /** Gives undefined when the product is not published in the market. */
  readProductForShopper(id: string, context: ShopperContext): Promise<ShopperProduct | undefined>;
  /** Gives only the products that are published in the market. */
  readCollectionForShopper(
    id: string,
    context: ShopperContext,
  ): Promise<ShopperCollection | undefined>;
}

/**
 * For a list that a person reads. The usual order of the database can be very slow, and the order "C"
 * puts "Ä" after "Z".
 */
const BY_TITLE = 'lower(title) collate "und-x-icu", id';
/** Counts only the products of the page, because a store can have thousands of collections. */
const FIND_COLLECTIONS = `
  with found as materialized (
    select collection.id, title ->> coalesce(collection.default_locale, store.default_locale) as title
    from collection join store on store.id = store_id
    where store_id = $1
      and strpos(
        lower(title ->> coalesce(collection.default_locale, store.default_locale)), lower($2)
      ) > 0
      and ($5::text[] is null or collection.id = any($5))
  ), page as (
    select * from found order by ${BY_TITLE} limit $3 offset $4
  )
  select (select count(*)::int from found) as total,
    (select coalesce(
      json_agg(
        json_build_object(
          'id', id,
          'title', title,
          'products', (
            select count(*) from collection_product
            where store_id = $1 and collection_id = page.id
          )
        ) order by ${BY_TITLE}
      ),
      '[]'
    ) from page) as collections`;

const NAME_PRODUCTS = `
  select json_strip_nulls(json_build_object(
    'id', product.id,
    'title', title ->> coalesce(product.default_locale, store.default_locale),
    'image', case when images -> 0 is not null
      then json_build_object('url', images -> 0 -> 'url') end,
    'isPublished', exists (
      select from product_publication
      where store_id = $1 and product_id = product.id
    )
  )) as product
  from unnest($2::text[]) with ordinality as wanted (id, place)
  join product on product.store_id = $1 and product.id = wanted.id
  join store on store.id = $1
  order by place`;

/** Each read is one statement, so that it cannot mix the data from before and after a save. */
const productJson = (onlyPrices = "") => `
  json_strip_nulls(json_build_object(
    'id', product.id,
    'handle', product.handle,
    'title', product.title,
    'description', product.description,
    'vendor', product.vendor,
    'productType', product.product_type,
    'tags', product.tags,
    'images', product.images,
    'metafields', product.metafields,
    'publishedIn', array(
      select market_id from product_publication publication
      where publication.store_id = product.store_id and publication.product_id = product.id
      order by market_id
    ),
    'variants', (
      select coalesce(json_agg(json_build_object(
        'id', variant.id,
        'sku', variant.sku,
        'available', variant.available,
        'options', variant.options,
        'prices', (
          select coalesce(json_object_agg(price.market_id, json_build_object(
            'amount', price.amount::text,
            'currency', price.currency,
            'compareAt', price.compare_at::text
          )), '{}')
          from variant_price price
          where price.store_id = variant.store_id and price.product_id = variant.product_id
            and price.variant_id = variant.id ${onlyPrices}
        )
      ) order by variant.position), '[]')
      from variant
      where variant.store_id = product.store_id and variant.product_id = product.id
    )
  ))`;

const LOCALE_OF_PRODUCT = "coalesce(product.default_locale, store.default_locale)";

const READ_PRODUCTS = `
  select ${LOCALE_OF_PRODUCT} as default_locale,
    ${productJson("and ($3::text is null or price.market_id = $3)")} as product
  from unnest($2::text[]) with ordinality as wanted (id, position)
  join product on product.store_id = $1 and product.id = wanted.id
  join store on store.id = product.store_id
  order by wanted.position`;

const MAX_STATES = 500;
/**
 * Some products have thousands of variants in many markets, or are in thousands of collections, and
 * 500 of them do not fit in memory.
 */
const MAX_ROWS = 20_000;

/** Gives at least one product, if there is one. */
const readStates = (candidates: string) => `
  with candidate as (${candidates} limit ${MAX_STATES}),
  wanted as (
    select *, sum((
      select count(*) from variant_price price
      where price.store_id = $1 and price.product_id = candidate.id
    ) + (
      select count(*) from collection_product item
      where item.store_id = $1 and item.product_id = candidate.id
    )) over (order by position rows between unbounded preceding and 1 preceding) as rows_before
    from candidate
  )
  select wanted.id, wanted.revision::float8 as revision, ${LOCALE_OF_PRODUCT} as "defaultLocale",
    store.default_locale as "storeLocale",
    case when product.id is not null then ${productJson()} end as product,
    (
      select coalesce(json_agg(json_build_object(
        'id', item.collection_id,
        'rank', item.position
      ) order by item.collection_id), '[]')
      from collection_product item
      where item.store_id = $1 and item.product_id = wanted.id
    ) as collections
  from wanted
  join store on store.id = $1
  left join product on product.store_id = $1 and product.id = wanted.id
  where coalesce(rows_before, 0) < ${MAX_ROWS}
  order by position`;
const READ_PRODUCTS_AFTER = readStates(`
  select id, revision, id as position from product
  where store_id = $1 and id > $2 order by id`);
const READ_CHANGED_PRODUCTS = readStates(`
  select product_id as id, revision, revision as position from product_change
  where store_id = $1 and revision > $2 order by revision`);

const readCollection = (onlyPublished: string) => `
  select coalesce(collection.default_locale, store.default_locale) as default_locale,
    json_strip_nulls(json_build_object(
    'id', collection.id,
    'handle', collection.handle,
    'title', collection.title,
    'description', collection.description,
    'productIds', array(
      select item.product_id from collection_product item ${onlyPublished}
      where item.store_id = collection.store_id and item.collection_id = collection.id
      order by item.position
    )
  )) as collection
  from collection join store on store.id = collection.store_id
  where collection.store_id = $1 and collection.id = $2`;

const READ_COLLECTION_FOR_MERCHANT = readCollection("");
const READ_COLLECTION_FOR_SHOPPER = readCollection(`
  join product_publication publication on publication.store_id = item.store_id
    and publication.product_id = item.product_id and publication.market_id = $3`);

/** $1 is the store and $2 is a JSON array with one object for each row. */
const insert = (table: string, columns: string) => `
  insert into ${table} (store_id, ${columns})
  select $1, ${columns} from json_populate_recordset(null::${table}, $2)`;

const SAVE_MARKETS = `${insert("market", "id, currency, countries")}
  on conflict (store_id, id) do update set
    currency = excluded.currency,
    countries = excluded.countries,
    saved_at = clock_timestamp()`;

/** Remembers the products of the statement `changed`, which gives an ID and a revision. */
const addChanges = (changed: string) => `
  with changed as (${changed})
  insert into product_change (store_id, product_id, revision, waiting_since)
  select $1, id, revision, revision from changed
  on conflict (store_id, product_id) do update set
    revision = excluded.revision,
    waiting_since = coalesce(product_change.waiting_since, product_change.revision)`;

/**
 * Two saves that lock their rows in the same order cannot wait for each other. The update takes its
 * revision after it has the lock of the row, so that the last save has the highest revision.
 */
const SAVE_PRODUCTS = addChanges(`
  ${insert(
    "product",
    "id, handle, title, description, vendor, product_type, tags, images, metafields, default_locale",
  )}
  order by id
  on conflict (store_id, id) do update set
    handle = excluded.handle,
    title = excluded.title,
    description = excluded.description,
    vendor = excluded.vendor,
    product_type = excluded.product_type,
    tags = excluded.tags,
    images = excluded.images,
    metafields = excluded.metafields,
    default_locale = excluded.default_locale,
    saved_at = clock_timestamp(),
    revision = nextval('product_revision')
  returning id, revision`);
const removeProductsWhere = (condition: string) =>
  addChanges(`
    delete from product where store_id = $1 and ${condition}
    returning id, nextval('product_revision') as revision`);
const REMOVE_OLD_PRODUCTS = removeProductsWhere("saved_at < $2");
const REMOVE_PRODUCTS = removeProductsWhere("id = any($2)");
/** For the products whose collections change. A product that comes later gets its own revision. */
const REVISE_PRODUCTS = addChanges(`
  update product set revision = nextval('product_revision') where store_id = $1 and id = any($2)
  returning id, revision`);
/**
 * Skips a row that a save has locked, because that row gets a new revision. This statement thus never
 * waits, and it cannot block a save that waits for it. It has no join: after a large save, PostgreSQL
 * can still believe that the table is empty. A join then compares each change with all rows, and the
 * index of a large store can need hours.
 */
const FORGET_CHANGES = `
  delete from product_change where ctid = any(array(
    select ctid from product_change where store_id = $1 and revision = any($2)
    for update skip locked
  ))`;
const ADD_PUBLICATIONS = insert("product_publication", "product_id, market_id");
const ADD_VARIANTS = insert("variant", "product_id, id, position, sku, available, options");
const ADD_PRICES = insert(
  "variant_price",
  "product_id, variant_id, market_id, amount, currency, compare_at",
);

const SAVE_COLLECTIONS = `
  ${insert("collection", "id, handle, title, description, default_locale")}
  order by id
  on conflict (store_id, id) do update set
    handle = excluded.handle,
    title = excluded.title,
    description = excluded.description,
    default_locale = excluded.default_locale,
    saved_at = clock_timestamp()`;
const READ_ITEMS = `
  select collection_id, product_id, position::float8 as position from collection_product
  where store_id = $1 and collection_id = any($2)`;
const SAVE_ITEMS = `
  ${insert("collection_product", "collection_id, product_id, position")}
  on conflict (store_id, collection_id, product_id) do update set position = excluded.position`;
const REMOVE_ITEMS = `
  delete from collection_product item
  using json_populate_recordset(null::collection_product, $2) as removed
  where item.store_id = $1 and item.collection_id = removed.collection_id
    and item.product_id = removed.product_id`;

/** Gives the rows of each table, with the column names as keys. */
function toRows(products: readonly Product[], default_locale: Locale) {
  return {
    products: products.map(({ productType, variants, publishedIn, ...product }) => ({
      ...product,
      default_locale,
      product_type: productType,
    })),
    publications: products.flatMap(({ id: product_id, publishedIn }) =>
      publishedIn.map((market_id) => ({ product_id, market_id })),
    ),
    variants: products.flatMap(({ id: product_id, variants }) =>
      variants.map(({ prices, ...variant }, position) => ({ ...variant, product_id, position })),
    ),
    prices: products.flatMap(({ id: product_id, variants }) =>
      variants.flatMap(({ id: variant_id, prices }) =>
        Object.entries(prices).map(([market_id, { compareAt, ...money }]) => ({
          ...money,
          product_id,
          variant_id,
          market_id,
          compare_at: compareAt,
        })),
      ),
    ),
  };
}

type ItemRow = { collection_id: string; product_id: string; position: number };

/** Gives the rows that a save must write or delete. A product that stays at its place has none. */
function compareItems(collections: readonly Collection[], stored: readonly ItemRow[]) {
  const current = new Map(collections.map(({ id }) => [id, new Map<string, number>()]));
  for (const { collection_id, product_id, position } of stored) {
    current.get(collection_id)?.set(product_id, position);
  }
  const placed: ItemRow[] = [];
  const removed: ItemRow[] = [];
  for (const { id: collection_id, productIds } of collections) {
    const positions = current.get(collection_id) ?? new Map<string, number>();
    for (const [product_id, position] of placeItems(productIds, positions)) {
      placed.push({ collection_id, product_id, position });
    }
    for (const id of productIds) positions.delete(id);
    for (const [product_id, position] of positions) {
      removed.push({ collection_id, product_id, position });
    }
  }
  return { placed, removed };
}

export function createCatalog(pool: Pool): Catalog {
  return {
    async createStore({ defaultLocale }, client) {
      const id = randomUUID() as StoreId;
      await (client ?? pool).query("insert into store (id, default_locale) values ($1, $2)", [
        id,
        defaultLocale,
      ]);
      return id;
    },
    async deleteStore(storeId, client) {
      const work = async (client: PoolClient) => {
        // The cleaning of the reports, and the count of an older server, lock their lines before the
        // stores. With the first lock, one of the two waits for the other or does not start. The
        // second one does the same for a count of this store.
        await lockInTransaction(client, "report", "all", "shared");
        await lockInTransaction(client, "report", storeId, "exclusive");
        await client.query(
          `with deleted as (delete from store where id = $1 returning id)
           insert into deleted_store select id from deleted`,
          [storeId],
        );
      };
      await (client ? work(client) : inTransaction(pool, work));
    },
    async listStores() {
      const { rows } = await pool.query<{ id: StoreId; defaultLocale: Locale }>(
        'select id, default_locale as "defaultLocale" from store',
      );
      return rows;
    },
    async listDeletedStores() {
      const { rows } = await pool.query<{ id: StoreId }>("select id from deleted_store");
      return rows.map(({ id }) => id);
    },
    async forgetDeletedStore(storeId) {
      await pool.query("delete from deleted_store where id = $1", [storeId]);
    },
    async listChangedStores() {
      const { rows } = await pool.query<{ id: StoreId }>(
        `select id from store cross join lateral (
           select revision from product_change where store_id = store.id order by revision limit 1
         ) oldest
         order by revision`,
      );
      return rows.map(({ id }) => id);
    },
    async readIndexDelays() {
      const { rows } = await pool.query<{ id: StoreId; seconds: number | null }>(
        // One read of the changes. PostgreSQL can read the full table for each store in a subquery.
        `select id, extract(epoch from clock_timestamp() - oldest)::float as seconds
         from store left join (
           select store_id, min(first_marked_at) as oldest from product_change group by store_id
         ) waiting on store_id = id`,
      );
      return new Map(rows.map(({ id, seconds }) => [id, seconds]));
    },
    forStore: (storeId, client) => storeCatalog(pool, storeId, client),
  };
}

function storeCatalog(pool: Pool, storeId: StoreId, ownClient?: PoolClient): StoreCatalog {
  const database = ownClient ?? pool;
  const inOneTransaction = (work: (client: PoolClient) => Promise<void>) =>
    ownClient ? work(ownClient) : inTransaction(pool, work);

  /** Also locks the store, so that a save and a deletion of the store cannot wait for each other. */
  async function defaultLocaleOf(client: PoolClient): Promise<Locale> {
    const { rows } = await client.query<{ default_locale: Locale }>(
      "select default_locale from store where id = $1 for key share",
      [storeId],
    );
    if (!rows[0]) throw new Error(`Store ${storeId} does not exist`);
    return rows[0].default_locale;
  }

  /**
   * No save of the store can be active during a removal, because a new product takes its revision
   * before it can wait for the removal of the old one. The removal then has the higher revision.
   */
  const waitForSaves = (client: PoolClient) =>
    client.query("select from store where id = $1 for update", [storeId]);

  /**
   * No save of a product can be active while a collection changes. The two cannot see each other
   * before the commit, so a new product would get into the index without its collection, and no change
   * would tell it. The collection can thus also lock its products in any order. A lock of the store
   * row would do the same, but it also makes new API keys wait.
   */
  const lockSaves = (client: PoolClient, mode: "shared" | "exclusive") =>
    lockInTransaction(client, "save", storeId, mode);

  /** Reads the products first, because one statement would need a join. See FORGET_CHANGES. */
  async function removeCollections(client: PoolClient, ids: readonly string[]) {
    const { rows } = await client.query<{ id: string }>(
      `select distinct product_id as id from collection_product
       where store_id = $1 and collection_id = any($2)`,
      [storeId, ids],
    );
    await client.query(REVISE_PRODUCTS, [storeId, rows.map(({ id }) => id)]);
    await client.query("delete from collection where store_id = $1 and id = any($2)", [
      storeId,
      ids,
    ]);
  }

  async function readProducts(ids: readonly string[], market?: string) {
    const { rows } = await database.query<{ default_locale: Locale; product: Product }>(
      READ_PRODUCTS,
      [storeId, ids, market],
    );
    return rows;
  }

  async function readStates(sql: string, after: string | number) {
    return (await database.query<ProductState>(sql, [storeId, after])).rows;
  }

  async function readCollection(sql: string, parameters: string[]) {
    const { rows } = await database.query<{ default_locale: Locale; collection: Collection }>(sql, [
      storeId,
      ...parameters,
    ]);
    return rows[0];
  }

  return {
    async readDefaultLocale() {
      const { rows } = await database.query<{ locale: Locale }>(
        "select default_locale as locale from store where id = $1",
        [storeId],
      );
      return rows[0]?.locale;
    },

    async isStopped() {
      const { rowCount } = await database.query(
        "select from store where id = $1 and stopped_at is not null",
        [storeId],
      );
      return rowCount === 1;
    },

    async changeDefaultLocale(locale) {
      await inOneTransaction(async (client) => {
        await lockSaves(client, "exclusive"); // The change locks the products in any order.
        const { rows } = await client.query<{ previous: Locale }>(
          `select default_locale as previous from store
           where id = $1 and default_locale <> $2 for no key update`,
          [storeId, locale],
        );
        if (!rows[0]) return;
        for (const table of ["product", "collection"]) {
          await client.query(
            `update ${table} set default_locale = $2 where store_id = $1 and default_locale is null`,
            [storeId, rows[0].previous],
          );
        }
        await client.query("update store set default_locale = $2 where id = $1", [storeId, locale]);
      });
    },

    async saveMarkets(markets, fallback) {
      await inOneTransaction(async (client) => {
        const { byCountry, fallback: others } = await readMarkets(client, storeId);
        const old = { byCountry: Object.fromEntries(byCountry), fallback: others };
        await client.query(
          "update store set fallback_country = $2, old_markets = $3 where id = $1",
          [storeId, fallback, JSON.stringify(old)],
        );
        const rows = markets.map((market) => ({ countries: [], ...market }));
        await client.query(SAVE_MARKETS, [storeId, JSON.stringify(rows)]);
        await client.query(
          `update market set countries = null, complete_at = null
           where store_id = $1 and id <> all($2)`,
          [storeId, markets.map(({ id }) => id)],
        );
      });
    },

    async completeMarkets() {
      await database.query(
        `update market set complete_at =
           coalesce((select max(revision) from product_change where store_id = $1), 0)
         where store_id = $1 and complete_at is null and countries is not null`,
        [storeId],
      );
    },

    async saveProducts(products) {
      await inOneTransaction(async (client) => {
        await lockSaves(client, "shared");
        const defaultLocale = await defaultLocaleOf(client);
        for (const product of products) checkProduct(product, defaultLocale);
        const rows = toRows(products, defaultLocale);

        const save = (sql: string, rows: object[]) =>
          client.query(sql, [storeId, JSON.stringify(rows)]);
        const remove = (table: string) =>
          client.query(`delete from ${table} where store_id = $1 and product_id = any($2)`, [
            storeId,
            products.map(({ id }) => id),
          ]);
        // This statement is first, because it makes a second save of the same product wait.
        await save(SAVE_PRODUCTS, rows.products);
        await remove("product_publication");
        await save(ADD_PUBLICATIONS, rows.publications);
        await remove("variant"); // This also removes the prices.
        await save(ADD_VARIANTS, rows.variants);
        await save(ADD_PRICES, rows.prices);
      });
    },

    async saveCollections(collections) {
      await inOneTransaction(async (client) => {
        await lockSaves(client, "exclusive");
        const defaultLocale = await defaultLocaleOf(client);
        for (const collection of collections) checkCollection(collection, defaultLocale);
        await client.query(SAVE_COLLECTIONS, [
          storeId,
          JSON.stringify(
            collections.map(({ productIds, ...collection }) => ({
              ...collection,
              default_locale: defaultLocale,
            })),
          ),
        ]);
        const { rows } = await client.query<ItemRow>(READ_ITEMS, [
          storeId,
          collections.map(({ id }) => id),
        ]);
        const { placed, removed } = compareItems(collections, rows);
        const changedIds = new Set([...placed, ...removed].map(({ product_id }) => product_id));
        if (changedIds.size === 0) return;
        await client.query(REMOVE_ITEMS, [storeId, JSON.stringify(removed)]);
        await client.query(SAVE_ITEMS, [storeId, JSON.stringify(placed)]);
        await client.query(REVISE_PRODUCTS, [storeId, [...changedIds]]);
      });
    },

    async removeNotSavedSince(time) {
      await inOneTransaction(async (client) => {
        await waitForSaves(client);
        await client.query(REMOVE_OLD_PRODUCTS, [storeId, time]);
        const { rows } = await client.query<{ id: string }>(
          "select id from collection where store_id = $1 and saved_at < $2",
          [storeId, time],
        );
        await removeCollections(
          client,
          rows.map(({ id }) => id),
        );
        await client.query("delete from market where store_id = $1 and saved_at < $2", [
          storeId,
          time,
        ]);
      });
    },

    async removeProducts(ids) {
      await inOneTransaction(async (client) => {
        await waitForSaves(client);
        await client.query(REMOVE_PRODUCTS, [storeId, ids]);
      });
    },

    async removeCollections(ids) {
      await inOneTransaction(async (client) => {
        await waitForSaves(client);
        await removeCollections(client, ids);
      });
    },

    async listProductIds() {
      const { rows } = await database.query<{ id: string }>(
        "select id from product where store_id = $1 order by id",
        [storeId],
      );
      return rows.map(({ id }) => id);
    },

    async readProductsForMerchant(ids) {
      return (await readProducts(ids)).map(({ product }) => product);
    },

    async readCollectionForMerchant(id) {
      return (await readCollection(READ_COLLECTION_FOR_MERCHANT, [id]))?.collection;
    },

    async findCollections({ text = "", ids, page, limit }) {
      const { rows } = await database.query<{ collections: CollectionSummary[]; total: number }>(
        FIND_COLLECTIONS,
        [storeId, text, limit, (page - 1) * limit, ids],
      );
      return rows[0] ?? { collections: [], total: 0 };
    },

    async nameProducts(ids) {
      const { rows } = await database.query<{ product: ProductSummary }>(NAME_PRODUCTS, [
        storeId,
        ids,
      ]);
      return rows.map(({ product }) => product);
    },

    readProductsAfter: (id) => readStates(READ_PRODUCTS_AFTER, id),
    readChangedProducts: (after = 0) => readStates(READ_CHANGED_PRODUCTS, after),

    async forgetChanges(changes) {
      await database.query(FORGET_CHANGES, [storeId, changes.map(({ revision }) => revision)]);
    },

    async readProductForShopper(id, context) {
      const [row] = await readProducts([id], context.market);
      return row && productForShopper(row.product, context, row.default_locale);
    },

    async readCollectionForShopper(id, { locale, market }) {
      const row = await readCollection(READ_COLLECTION_FOR_SHOPPER, [id, market]);
      return row && collectionForShopper(row.collection, locale, row.default_locale);
    },
  };
}
