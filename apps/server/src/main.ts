import { serve } from "@hono/node-server";
import { migrate } from "@primrow/core";
import { createOpenSearchEngine } from "@primrow/search";
import { createShopify, migrations as shopifyMigrations } from "@primrow/shopify";
import { Pool } from "pg";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);

const database = new Pool({
  connectionString: config.DATABASE_URL,
  connectionTimeoutMillis: 2000,
});
// Without this listener, a lost idle connection stops the process.
database.on("error", (error) => console.error("Database connection lost:", error.message));

// A self-hosted installation has no other moment to change the tables.
await migrate(database)
  .then(() => migrate(database, shopifyMigrations))
  .catch((error) => {
    // Show the reason only. The details of a database error can contain data. A refused connection
    // to more than one address has a code and no message.
    console.error("The database migration failed:", error.message || error.code);
    process.exit(1);
  });

const search = createOpenSearchEngine({ url: config.OPENSEARCH_URL });

const { SHOPIFY_APPS: apps, ENCRYPTION_KEY: encryptionKey } = config;
const shopify =
  apps && encryptionKey ? createShopify({ pool: database, apps, encryptionKey }) : undefined;

const app = createApp({
  checks: {
    database: async () => {
      await database.query("select 1");
    },
    search: () => search.ping(),
  },
  onCheckError: (name, error) =>
    console.error(`${name} is not available:`, error instanceof Error ? error.message : error),
  adminDir: config.ADMIN_DIR,
  shopify,
  log: (message) => console.log(message),
  // As for a migration, the message of a database error can contain data, but its code cannot.
  onError: (error) =>
    console.error("A request failed:", (error as { code?: string }).code ?? error.message),
});

const server = serve({ fetch: app.fetch, port: config.PORT }, ({ port }) =>
  console.log(`Primrow listens on port ${port}`),
);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await new Promise((resolve) => server.close(resolve));
  await Promise.all([database.end(), search.close()]);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
