import type { Pool, PoolClient } from "pg";

export async function inTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  // Without a listener, a lost connection stops the process. The active query also rejects.
  const ignore = () => {};
  client.on("error", ignore);
  try {
    return await inTransactionOf(client, () => work(client));
  } finally {
    client.off("error", ignore);
    client.release();
  }
}

/** For a caller that must keep one connection, for example because it has a lock. */
export async function inTransactionOf<T>(client: PoolClient, work: () => Promise<T>): Promise<T> {
  await client.query("begin");
  try {
    const result = await work();
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  }
}
