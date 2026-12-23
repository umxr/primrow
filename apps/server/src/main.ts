import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { migrate } from "@primrow/core";
import { createOpenSearchEngine } from "@primrow/search";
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
await migrate(database).catch((error) => {
  // Show the reason only. The details of a database error can contain data. A refused connection
  // to more than one address has a code and no message.
  console.error("The database migration failed:", error.message || error.code);
  process.exit(1);
});

const search = createOpenSearchEngine({ url: config.OPENSEARCH_URL });

const app = createApp({
  checks: {
    database: async () => {
      await database.query("select 1");
    },
    search: () => search.ping(),
  },
  onCheckError: (name, error) =>
    console.error(`${name} is not available:`, error instanceof Error ? error.message : error),
});

if (config.ADMIN_DIR) {
  app.use("/*", serveStatic({ root: config.ADMIN_DIR }));
}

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
