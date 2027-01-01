import { DatabaseError, type Pool, type PoolClient } from "pg";
import type { StoreId } from "./model.ts";

/** The maximums that the operator agreed with a merchant, or that the merchant pays for. A store above them keeps its search. */
export interface Plan {
  name: string;
  maxProducts: number;
  /** The pages of a search in one month. The pages of a collection and the suggestions do not count. */
  maxSearches: number;
}

export interface PlanWithSearches extends Plan {
  /** In the present month in UTC. */
  searches: number;
}

/** What a store with a plan uses now. */
export interface PlanUse extends PlanWithSearches {
  products: number;
}

/** The deletion of the store ended while the plan waited for it. */
const isWithoutStore = (error: unknown) => error instanceof DatabaseError && error.code === "23503";

/** Without a plan, the store has no maximum. Gives false when the store does not exist. */
export async function setPlan(
  database: Pool | PoolClient,
  id: StoreId,
  plan: Plan | undefined,
): Promise<boolean> {
  if (!plan) {
    const { rowCount } = await database.query(
      `with old as (delete from store_plan where store_id = $1)
       select from store where id = $1`,
      [id],
    );
    return rowCount === 1;
  }
  const insert = database.query(
    `insert into store_plan (store_id, name, max_products, max_searches)
     select id, $2, $3, $4 from store where id = $1
     on conflict (store_id) do update
       set (name, max_products, max_searches) =
         (excluded.name, excluded.max_products, excluded.max_searches)`,
    [id, plan.name, plan.maxProducts, plan.maxSearches],
  );
  return insert.then(
    ({ rowCount }) => rowCount === 1,
    (error) => {
      if (isWithoutStore(error)) return false;
      throw error;
    },
  );
}

const PLAN = `name, max_products as "maxProducts", max_searches as "maxSearches",
  coalesce((
    select searches::float from store_usage
    where store_usage.store_id = store_plan.store_id
      and month = date_trunc('month', now() at time zone 'UTC')::date
  ), 0) as searches`;

export async function readPlan(pool: Pool, id: StoreId): Promise<PlanWithSearches | undefined> {
  const { rows } = await pool.query<PlanWithSearches>(
    `select ${PLAN} from store_plan where store_id = $1`,
    [id],
  );
  return rows[0];
}

/** Gives only the stores that have a plan. */
export async function readPlanUses(pool: Pool): Promise<Map<StoreId, PlanUse>> {
  const { rows } = await pool.query<PlanUse & { id: StoreId }>(
    `select store_id as id, ${PLAN},
       (select count(*)::int from product where product.store_id = store_plan.store_id) as products
     from store_plan`,
  );
  return new Map(rows.map(({ id, ...use }) => [id, use]));
}
