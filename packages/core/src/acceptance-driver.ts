import { Pool } from "pg";
import type {
  CatalogDriver,
  ProductView,
  Product as TestProduct,
} from "../../../tests/acceptance/catalog-driver.ts";
import { createCatalog, type Metafield, migrate, type Product, type StoreId } from "./index.ts";

function toMetafield(value: TestProduct["metafields"][string]): Metafield {
  switch (typeof value) {
    case "string":
      return { type: "string", value };
    case "number":
      return { type: "number", value };
    case "boolean":
      return { type: "boolean", value };
    default:
      return { type: "localizedText", value };
  }
}

/** The acceptance tests have no words for tags, images and availability. */
export function toProduct({ variants, metafields, ...product }: TestProduct): Product {
  return {
    ...product,
    tags: [],
    images: [],
    variants: variants.map(({ id, options, prices }) => ({
      id,
      available: true,
      options,
      prices: Object.fromEntries(
        prices.map(({ market, amount, currency }) => [
          market,
          { amount: String(amount), currency },
        ]),
      ),
    })),
    metafields: Object.fromEntries(
      Object.entries(metafields).map(([key, value]) => [key, toMetafield(value)]),
    ),
  };
}

export const driver: CatalogDriver = {
  async migrate(databaseUrl) {
    const pool = new Pool({ connectionString: databaseUrl });
    await migrate(pool);
    await pool.end();
  },

  async open(databaseUrl) {
    const pool = new Pool({ connectionString: databaseUrl });
    const catalog = createCatalog(pool);
    const store = (id: string) => catalog.forStore(id as StoreId);
    return {
      createStore: (options) => catalog.createStore(options),
      saveMarket: (storeId, market) => store(storeId).saveMarkets([market]),
      saveProduct: (storeId, product) => store(storeId).saveProducts([toProduct(product)]),
      saveCollection: (storeId, collection) => store(storeId).saveCollections([collection]),
      async readProduct(storeId, id, context) {
        const product = await store(storeId).readProductForShopper(id, context);
        return (
          product && {
            id: product.id,
            title: product.title,
            description: product.description,
            variants: product.variants.map(({ id, options, price }) => ({
              id,
              options,
              price: price && { amount: Number(price.amount), currency: price.currency },
            })),
            // The acceptance tests have no lists.
            metafields: product.metafields as ProductView["metafields"],
          }
        );
      },
      async readCollection(storeId, id, context) {
        const collection = await store(storeId).readCollectionForShopper(id, context);
        // The acceptance tests have no words for the handle and the description.
        return (
          collection && {
            id: collection.id,
            title: collection.title,
            productIds: collection.productIds,
          }
        );
      },
      listProductIds: (storeId) => store(storeId).listProductIds(),
      close: () => pool.end(),
    };
  },
};
