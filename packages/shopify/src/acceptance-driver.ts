import { Pool } from "pg";
import type { ShopifyDriver } from "../../../tests/acceptance/shopify-import.test.ts";

export const driver: ShopifyDriver = {
  async findStoreId(databaseUrl, shop) {
    const pool = new Pool({ connectionString: databaseUrl });
    try {
      const { rows } = await pool.query("select store_id from shopify_shop where domain = $1", [
        shop,
      ]);
      return rows[0].store_id;
    } finally {
      await pool.end();
    }
  },
};
