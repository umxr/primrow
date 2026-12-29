import { parentPort } from "node:worker_threads";
import { createVault, createWebhooks } from "@primrow/core";
import { hasLeft } from "@primrow/shopify";
import { loadConfig } from "./config.ts";
import { connectDatabase } from "./database.ts";
import { runWebhooks } from "./webhooks.ts";

// Unknown servers decide how much work their answers make. This file runs in its own thread, so that
// they cannot use the time of the thread that answers the searches.
const config = loadConfig(process.env);
const stopping = new AbortController();
parentPort?.once("message", () => stopping.abort());

if (config.ENCRYPTION_KEY) {
  const database = connectDatabase(config.DATABASE_URL, { max: 4 });
  await runWebhooks({
    webhooks: createWebhooks(database, createVault(config.ENCRYPTION_KEY), hasLeft),
    toPrivate: config.WEBHOOKS_TO_PRIVATE_ADDRESSES === "true",
    signal: stopping.signal,
    log: (message) => console.log(message),
  });
  await database.end();
}
// A question to a name server can still wait for its answer.
process.exit();
