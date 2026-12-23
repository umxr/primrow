import { readdir, readFile } from "node:fs/promises";
import type { Pool } from "pg";
import { inTransaction } from "./transaction.ts";

/** The SQL files of one package. The prefix keeps equal file names of two packages apart. */
export interface Migrations {
  prefix: string;
  folder: URL;
}

// These names are in databases that exist, so the core has no prefix.
const CORE: Migrations = { prefix: "", folder: new URL("../migrations/", import.meta.url) };
/** Any fixed number that no other user of the database takes for an advisory lock. */
const LOCK = 7_746_297;

/**
 * Applies each new file of the folder, in the order of the names. Servers that start together wait
 * for each other. Apply the core first, because other packages refer to its tables.
 */
export async function migrate(pool: Pool, { prefix, folder } = CORE): Promise<void> {
  const files = (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    const name = prefix + file;
    const sql = await readFile(new URL(file, folder), "utf8");
    await inTransaction(pool, async (client) => {
      await client.query("select pg_advisory_xact_lock($1)", [LOCK]);
      await client.query(
        "create table if not exists migration (name text primary key, applied_at timestamptz not null default now())",
      );
      const { rowCount } = await client.query(
        "insert into migration (name) values ($1) on conflict do nothing",
        [name],
      );
      if (rowCount === 0) return;
      await client.query(sql).catch((error) => {
        // The message of PostgreSQL can contain data of a merchant. Its own log has the full text.
        throw new Error(`${name}: ${error.code ?? error.message}`, { cause: error });
      });
    });
  }
}
