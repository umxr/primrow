import type { Pool } from "pg";
import type { StoreId } from "./model.ts";

/** Gives false when the store does not exist. */
export async function setStopped(pool: Pool, id: StoreId, isStopped: boolean): Promise<boolean> {
  const { rowCount } = await pool.query(
    "update store set stopped_at = case when $2 then coalesce(stopped_at, now()) end where id = $1",
    [id, isStopped],
  );
  return rowCount === 1;
}

/** Gives the stores for which the operator stopped Primrow. */
export async function findStoppedStores(pool: Pool): Promise<Set<StoreId>> {
  const { rows } = await pool.query<{ id: StoreId }>(
    "select id from store where stopped_at is not null",
  );
  return new Set(rows.map(({ id }) => id));
}
