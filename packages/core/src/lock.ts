import type { Pool, PoolClient } from "pg";

/**
 * Two types of work on the same store do not wait for each other. All versions of the server must use
 * the same numbers. The Shopify connector uses 0 for its installations.
 */
const TYPES = { import: 1, index: 2, save: 3, order: 4, report: 5 };

/**
 * Waits until no other transaction has a conflict with this lock, and keeps it until the end of the
 * transaction. Many transactions can have a shared lock together.
 */
export async function lockInTransaction(
  client: PoolClient,
  type: keyof typeof TYPES,
  key: string,
  mode: "shared" | "exclusive",
): Promise<void> {
  const lock = mode === "shared" ? "pg_advisory_xact_lock_shared" : "pg_advisory_xact_lock";
  await client.query(`select ${lock}(hashtextextended($1, $2))`, [key, TYPES[type]]);
}

/** Tells if the transaction has the lock now, and does not wait for it. No other transaction has it then. */
export async function tryLockInTransaction(
  client: PoolClient,
  type: keyof typeof TYPES,
  key: string,
): Promise<boolean> {
  const { rows } = await client.query<{ locked: boolean }>(
    "select pg_try_advisory_xact_lock(hashtextextended($1, $2)) as locked",
    [key, TYPES[type]],
  );
  return rows[0]?.locked === true;
}

/** This connection has the lock, so a process that lost the lock cannot use it to change data. */
export interface Lock {
  client: PoolClient;
  release(): Promise<void>;
}

/** Gives undefined when a different process has the lock. A crash also removes the lock. */
export async function tryLock(
  pool: Pool,
  type: keyof typeof TYPES,
  key: string,
): Promise<Lock | undefined> {
  const client = await pool.connect();
  // Without a listener, a lost connection stops the process. The active query also rejects.
  const ignore = () => {};
  client.on("error", ignore);
  const release = async () => {
    const isLost = await client.query("select pg_advisory_unlock_all()").then(
      () => false,
      () => true,
    );
    client.off("error", ignore);
    client.release(isLost);
  };
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_lock(hashtextextended($1, $2)) as locked",
      [key, TYPES[type]],
    );
    if (rows[0]?.locked) return { client, release };
  } catch (error) {
    await release();
    throw error;
  }
  await release();
  return undefined;
}
