// The parts that the commands of the operator have in common.
import type { StoreId } from "@primrow/core";
import type { Pool } from "pg";
import { loadConfig } from "./config.ts";
import { connectDatabase } from "./database.ts";

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function fail(reason: string, code: 1 | 2): never {
  console.error(reason);
  process.exit(code);
}

/**
 * Changes one store, and ends the process with the code 1 when the server does not have it, or with the
 * code 2 when the database does not answer. `change` gives false for a store that does not exist.
 */
export async function changeStore(
  id: string,
  change: (database: Pool, id: StoreId) => Promise<boolean>,
): Promise<void> {
  const config = (() => {
    try {
      return loadConfig(process.env);
    } catch (error) {
      return fail((error as Error).message, 2);
    }
  })();
  const database = connectDatabase(config.DATABASE_URL, {
    max: 1,
    connectionTimeoutMillis: 5000,
    // PostgreSQL then also ends the change, so that it cannot come after we tell of a failure.
    statement_timeout: 5000,
    query_timeout: 10_000,
  });
  const isKnown =
    UUID.test(id) &&
    (await change(database, id as StoreId).catch((error) =>
      // As for a migration, the message of a database error can contain data, but its code cannot.
      fail(`The database does not answer: ${error.code ?? error.message}`, 2),
    ));
  if (!isKnown) fail("This server has no store with this ID, so nothing changed", 1);
  await database.end();
}
