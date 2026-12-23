import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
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
  /** Deletes the store and all its data. You can repeat it. */
  deleteStore(storeId: StoreId, client?: PoolClient): Promise<void>;
  /**
   * The only access to the data of a store, so that no operation can omit the store. With a client,
   * all operations are part of the transaction that the caller must open on that client.
   */
  forStore(storeId: StoreId, client?: PoolClient): StoreCatalog;
}

/**
 * Each save adds the item, or replaces the whole item that has the same ID. You can repeat it.
 * It rejects a text that does not have the default locale of the store.
 */
export interface StoreCatalog {
  saveMarket(market: Market): Promise<void>;
  /**
   * Saves all of the products or none. The markets must exist. The number of queries does not
   * depend on the number of products, so an import must save many products in each call.
   */
  saveProducts(products: readonly Product[]): Promise<void>;
  /** Saves all of the collections or none, also with a fixed number of queries. */
  saveCollections(collections: readonly Collection[]): Promise<void>;
  /**
   * Removes each market, product and collection that had no save since this time. The time must come
   * from the clock of the database, because each save uses that clock.
   */
  removeNotSavedSince(time: Date): Promise<void>;

  /** For the merchant: includes drafts, and gives all locales and markets. */
  listProductIds(): Promise<string[]>;
  /** For the merchant. Gives the products in the order of the IDs, without the IDs that do not exist. */
  readProductsForMerchant(ids: readonly string[]): Promise<Product[]>;
  /** For the merchant. The product IDs include drafts and products that do not exist yet. */
  readCollectionForMerchant(id: string): Promise<Collection | undefined>;

  /** Gives undefined when the product is not published in the market. */
  readProductForShopper(id: string, context: ShopperContext): Promise<ShopperProduct | undefined>;
  /** Gives only the products that are published in the market. */
  readCollectionForShopper(
    id: string,
    context: ShopperContext,
  ): Promise<ShopperCollection | undefined>;
}

/** Each read is one statement, so that it cannot mix the data from before and after a save. */
const READ_PRODUCTS = `
  select store.default_locale, json_strip_nulls(json_build_object(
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
            and price.variant_id = variant.id and ($3::text is null or price.market_id = $3)
        )
      ) order by variant.position), '[]')
      from variant
      where variant.store_id = product.store_id and variant.product_id = product.id
    )
  )) as product
  from unnest($2::text[]) with ordinality as wanted (id, position)
  join product on product.store_id = $1 and product.id = wanted.id
  join store on store.id = product.store_id
  order by wanted.position`;

const readCollection = (onlyPublished: string) => `
  select store.default_locale, json_strip_nulls(json_build_object(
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

/** Two saves that lock their rows in the same order cannot wait for each other. */
const SAVE_PRODUCTS = `
  ${insert(
    "product",
    "id, handle, title, description, vendor, product_type, tags, images, metafields",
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
    saved_at = clock_timestamp()`;
const ADD_PUBLICATIONS = insert("product_publication", "product_id, market_id");
const ADD_VARIANTS = insert("variant", "product_id, id, position, sku, available, options");
const ADD_PRICES = insert(
  "variant_price",
  "product_id, variant_id, market_id, amount, currency, compare_at",
);

const SAVE_COLLECTIONS = `
  ${insert("collection", "id, handle, title, description")}
  order by id
  on conflict (store_id, id) do update set
    handle = excluded.handle,
    title = excluded.title,
    description = excluded.description,
    saved_at = clock_timestamp()`;
/** One collection can have all products of the store, so each ID of a product is in $2 one time. */
const ADD_COLLECTION_PRODUCTS = `
  insert into collection_product (store_id, collection_id, product_id, position)
  select $1, collection.id, item.product_id, item.position
  from json_to_recordset($2) as collection (id text, "productIds" json)
  cross join json_array_elements_text("productIds") with ordinality as item (product_id, position)`;

/** Gives the rows of each table, with the column names as keys. */
function toRows(products: readonly Product[]) {
  return {
    products: products.map(({ productType, variants, publishedIn, ...product }) => ({
      ...product,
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
      await (client ?? pool).query("delete from store where id = $1", [storeId]);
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

  async function readProducts(ids: readonly string[], market?: string) {
    const { rows } = await database.query<{ default_locale: Locale; product: Product }>(
      READ_PRODUCTS,
      [storeId, ids, market],
    );
    return rows;
  }

  async function readCollection(sql: string, parameters: string[]) {
    const { rows } = await database.query<{ default_locale: Locale; collection: Collection }>(sql, [
      storeId,
      ...parameters,
    ]);
    return rows[0];
  }

  return {
    async saveMarket({ id, currency }) {
      await database.query(
        `insert into market (store_id, id, currency) values ($1, $2, $3)
         on conflict (store_id, id) do update set
           currency = excluded.currency,
           saved_at = clock_timestamp()`,
        [storeId, id, currency],
      );
    },

    async saveProducts(products) {
      await inOneTransaction(async (client) => {
        const defaultLocale = await defaultLocaleOf(client);
        for (const product of products) checkProduct(product, defaultLocale);
        const rows = toRows(products);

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
        const defaultLocale = await defaultLocaleOf(client);
        for (const collection of collections) checkCollection(collection, defaultLocale);
        const rows = JSON.stringify(collections);
        // As for products, this statement makes a second save of the same collection wait.
        await client.query(SAVE_COLLECTIONS, [storeId, rows]);
        await client.query(
          "delete from collection_product where store_id = $1 and collection_id = any($2)",
          [storeId, collections.map(({ id }) => id)],
        );
        await client.query(ADD_COLLECTION_PRODUCTS, [storeId, rows]);
      });
    },

    async removeNotSavedSince(time) {
      await inOneTransaction(async (client) => {
        for (const table of ["product", "collection", "market"]) {
          await client.query(`delete from ${table} where store_id = $1 and saved_at < $2`, [
            storeId,
            time,
          ]);
        }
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
