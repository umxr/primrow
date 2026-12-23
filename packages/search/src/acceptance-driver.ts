import { createCatalog, type Market, type StoreId } from "@primrow/core";
import { Pool } from "pg";
import type { SearchDriver } from "../../../tests/acceptance/search-driver.ts";
import { toProduct } from "../../core/src/acceptance-driver.ts";
import { createOpenSearchEngine, MAX_RESULTS } from "./index.ts";

export const driver: SearchDriver = {
  async open(urls) {
    const pool = new Pool({ connectionString: urls.database });
    const catalog = createCatalog(pool);
    const engine = createOpenSearchEngine({ url: urls.engine });
    return {
      async replaceProducts(storeId, products) {
        const store = catalog.forStore(storeId as StoreId);
        const { rows } = await pool.query("select clock_timestamp() as now");
        // A new import also saves the markets again.
        const markets = await pool.query<Market>(
          "select id, currency from market where store_id = $1",
          [storeId],
        );
        for (const market of markets.rows) await store.saveMarket(market);
        await store.saveProducts(products.map(toProduct));
        await store.removeNotSavedSince(rows[0].now);
      },
      deleteStore: (storeId) => catalog.deleteStore(storeId as StoreId),
      async search(storeId, query) {
        const { products } = await engine.search(storeId as StoreId, {
          ...query,
          limit: MAX_RESULTS,
        });
        return products.map(({ id }) => id);
      },
      count: async (storeId, query) =>
        (await engine.search(storeId as StoreId, { ...query, limit: 24 })).total,
      requestRebuild: (storeId) => engine.requestRebuild(storeId as StoreId),
      liveIndex: async (storeId) =>
        (await engine.readIndexes(storeId as StoreId)).get(storeId as StoreId)?.live?.name,
      close: async () => void (await Promise.all([pool.end(), engine.close()])),
    };
  },
};
