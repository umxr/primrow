import { Pool } from "pg";
import type { BillingDriver } from "../../../tests/acceptance/billing.test.ts";
import type { ComparisonDriver } from "../../../tests/acceptance/shopify-changes.test.ts";
import type { TimeDriver } from "../../../tests/acceptance/shopify-collections.test.ts";
import type { ShopifyDriver } from "../../../tests/acceptance/shopify-import.test.ts";

export const driver: ShopifyDriver & ComparisonDriver & TimeDriver & BillingDriver = {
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
  async passTime(databaseUrl, shop, minutes) {
    const pool = new Pool({ connectionString: databaseUrl });
    try {
      await pool.query(
        "update shopify_change set due_at = due_at - $2 * interval '1 minute' where shop = $1",
        [shop, minutes],
      );
      await pool.query(
        `update shopify_installation set
           confirmed_at = confirmed_at - $2 * interval '1 minute',
           opened_at = opened_at - $2 * interval '1 minute',
           removed_at = removed_at - $2 * interval '1 minute',
           uninstalled_at = uninstalled_at - $2 * interval '1 minute',
           scopes_at = scopes_at - $2 * interval '1 minute'
         where shop = $1`,
        [shop, minutes],
      );
    } finally {
      await pool.end();
    }
  },
  async ageBilling(databaseUrl, shop, hours) {
    const pool = new Pool({ connectionString: databaseUrl });
    try {
      await pool.query(
        `update shopify_billing set
           read_at = read_at - $2 * interval '1 hour',
           next_read_at = next_read_at - $2 * interval '1 hour',
           stops_at = stops_at - $2 * interval '1 hour'
         where shop = $1`,
        [shop, hours],
      );
    } finally {
      await pool.end();
    }
  },
  async readBillingTime(databaseUrl, shop) {
    const pool = new Pool({ connectionString: databaseUrl });
    try {
      const { rows } = await pool.query<{ readAt: Date | null }>(
        'select read_at as "readAt" from shopify_billing where shop = $1',
        [shop],
      );
      return rows[0]?.readAt ?? null;
    } finally {
      await pool.end();
    }
  },
};
