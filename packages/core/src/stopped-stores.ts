import type { Pool, PoolClient } from "pg";
import type { StoreId } from "./model.ts";

/** For a query with the table `store`. The shoppers then get no products, for one of two reasons. */
export const IS_STOPPED = "(store.stopped_at is not null or store.paused_at is not null)";

/**
 * Only for the operator. Tells if the shoppers get no products now, because a pause stays after a start.
 * Gives undefined when the store does not exist.
 */
export async function setStopped(
  pool: Pool,
  id: StoreId,
  isStopped: boolean,
): Promise<{ isStopped: boolean } | undefined> {
  const { rows } = await pool.query<{ isStopped: boolean }>(
    `update store set stopped_at = case when $2 then now() end where id = $1
     returning ${IS_STOPPED} as "isStopped"`,
    [id, isStopped],
  );
  return rows[0];
}

/** For the connector of a platform. It has the same effect as a stop by the operator. */
export async function setPaused(client: PoolClient, id: StoreId, isPaused: boolean): Promise<void> {
  await client.query(
    `update store set paused_at = case when $2 then now() end
     where id = $1 and (paused_at is not null) <> $2`,
    [id, isPaused],
  );
}

/** Gives the stores for which the operator stopped Primrow. */
export async function findStoppedStores(pool: Pool): Promise<Set<StoreId>> {
  const { rows } = await pool.query<{ id: StoreId }>(
    "select id from store where stopped_at is not null",
  );
  return new Set(rows.map(({ id }) => id));
}
