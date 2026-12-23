import { Pool } from "pg";
import type { ComparisonDriver } from "../../../tests/acceptance/shopify-changes.test.ts";
import type { ShopifyDriver } from "../../../tests/acceptance/shopify-import.test.ts";

export const driver: ShopifyDriver & ComparisonDriver = {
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
  async requestComparison(databaseUrl, shop, type) {
    const pool = new Pool({ connectionString: databaseUrl });
    const column = type === "recent" ? "next_comparison_at" : "next_import_at";
    try {
      await pool.query(`update shopify_import set ${column} = now() where shop = $1`, [shop]);
    } finally {
      await pool.end();
    }
  },
};
