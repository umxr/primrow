// Stops Primrow for one store, or starts it again. See docs/self-hosting.md.
//   node apps/server/src/switch-store.ts stop <store ID>
//   node apps/server/src/switch-store.ts start <store ID>
// The exit code is 0 after the change, 1 when the server has no store with this ID, and 2 for a wrong
// command or a database without an answer.
import { type StoreId, setStopped } from "@primrow/core";
import { loadConfig } from "./config.ts";
import { connectDatabase } from "./database.ts";

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

function fail(reason: string, code: 1 | 2): never {
  console.error(reason);
  process.exit(code);
}

const [command, id, ...rest] = process.argv.slice(2);
if ((command !== "stop" && command !== "start") || !id || rest.length > 0) {
  fail('Use "stop" or "start", and the ID of one store', 2);
}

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
  (await setStopped(database, id as StoreId, command === "stop").catch((error) =>
    // As for a migration, the message of a database error can contain data, but its code cannot.
    fail(`The database does not answer: ${error.code ?? error.message}`, 2),
  ));
if (!isKnown) fail("This server has no store with this ID, so nothing changed", 1);

console.log(
  command === "stop"
    ? `Primrow is stopped for the store ${id}. In some seconds, its theme shows its own products.`
    : `Primrow is started for the store ${id}. Its shoppers see the products of Primrow in some seconds.`,
);
await database.end();
