// Shows the state of each store to the operator of the server. See docs/self-hosting.md.
//   node apps/server/src/stores.ts           One line for each store, with the problems first
//   node apps/server/src/stores.ts --alert   For the regular check. Reads its memory from the input.
//                                            Writes the new memory in one line, and then the news
// The exit code is 0 without a problem, 1 when a store has a problem, and 2 when nobody can know it.
// With --alert, a problem of a store also gives 0, because the check itself operates.
import { text } from "node:stream/consumers";
import { readPlanUses } from "@primrow/core";
import { createOpenSearchEngine } from "@primrow/search";
import { readStopsWithoutPlan } from "@primrow/shopify";
import { loadConfig } from "./config.ts";
import { connectDatabase } from "./database.ts";
import { findNews, parseMemory } from "./store-alerts.ts";
import { isPresent, readStoreStates, type StoreState } from "./store-states.ts";
import { formatStores } from "./store-table.ts";

const DEADLINE_MS = 60_000;
/** A store with many changes needs less than one second. */
const QUERY_MS = 20_000;

function fail(reason: string): never {
  console.error(reason);
  process.exit(2);
}

// A check that stays open would stop the next ones.
setTimeout(() => fail("The check needs too much time"), DEADLINE_MS).unref();

const options = process.argv.slice(2);
const isAlert = options[0] === "--alert";
if (options.length > (isAlert ? 1 : 0)) fail("Use no option, or --alert");

const config = (() => {
  try {
    return loadConfig(process.env);
  } catch (error) {
    return fail((error as Error).message);
  }
})();
const database = connectDatabase(config.DATABASE_URL, {
  max: 2,
  connectionTimeoutMillis: 5000,
  query_timeout: QUERY_MS,
});
const engine = createOpenSearchEngine({ url: config.OPENSEARCH_URL });

// As for a migration, the message of a database error can contain data, but its code cannot.
const databaseFailed = (error: Error & { code?: string }) =>
  fail(`The database does not answer: ${error.code ?? error.message}`);
const { stores, engineError } = await readStoreStates(database, engine).catch(databaseFailed);
const hasProblem = ({ problems }: StoreState) => problems.some(isPresent);

if (isAlert) {
  // Without the engine, the news would be wrong. The missing check then gives its own alert.
  if (engineError) fail(engineError.message);
  const { memory, lines } = findNews(stores, parseMemory(await text(process.stdin)), Date.now());
  console.log([JSON.stringify(memory), ...lines].join("\n"));
} else {
  const { SHOPIFY_PAID_APP: paidApp } = config;
  const [plans, stops] = await Promise.all([
    readPlanUses(database),
    paidApp ? readStopsWithoutPlan(database, paidApp) : undefined,
  ]).catch(databaseFailed);
  console.log(formatStores(stores, plans, stops));
  if (engineError) console.error(`The search engine does not answer: ${engineError.message}`);
  process.exitCode = engineError ? 2 : stores.some(hasProblem) ? 1 : 0;
}
await Promise.all([database.end(), engine.close()]);
