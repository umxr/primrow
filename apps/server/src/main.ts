import type { Server, ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { serve } from "@hono/node-server";
import {
  createCatalog,
  createEvents,
  createKeys,
  createMarkets,
  createPeople,
  createReports,
  createRuleSets,
  createSignIn,
  createUsage,
  createVault,
  createWebhooks,
  limitKeptEvents,
  migrate,
} from "@primrow/core";
import { createOpenSearchEngine, runIndexer } from "@primrow/search";
import {
  createShopify,
  deleteRemovedStores,
  endOldStops,
  hasLeft,
  migrations as shopifyMigrations,
} from "@primrow/shopify";
import type { PoolConfig } from "pg";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { connectDatabase } from "./database.ts";
import { createEmailSender } from "./email.ts";
import { createGoogle } from "./google.ts";
import { createMerchandisedOrder } from "./merchandised-order.ts";
import { runInThread } from "./thread.ts";
import { createTurns, limitsFor } from "./turns.ts";

const config = loadConfig(process.env);

const connect = (options?: PoolConfig) => connectDatabase(config.DATABASE_URL, options);
const database = connect();
// A search checks its key and its rules here. Without an answer in 2 seconds, it continues with
// the last check.
const keyDatabase = connect({ max: 4, connectionTimeoutMillis: 1000, query_timeout: 1000 });
// A connection can wait many seconds for Shopify, and a search must not wait for it. Two imports can
// each keep one connection, and for each of them, five saves of its shop can wait for a batch.
// Ten comparisons can each keep one while Shopify gives a token, and a merchant must not wait then.
const shopifyDatabase = connect({ max: 20, connectionTimeoutMillis: 10_000 });
// The indexer keeps connections while it waits for the search engine.
const indexerDatabase = connect({ max: 8, connectionTimeoutMillis: 10_000 });

// Many events at the same time must not take the connections of the merchants.
const eventDatabase = connect({ max: 3, connectionTimeoutMillis: 1000 });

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

/** A search that waits longer is too late for the shopper. */
const MAX_WAIT_MS = 1000;
/** Correct for a small engine, until the engine tells its number. */
const turns = createTurns(limitsFor(4), MAX_WAIT_MS);

const log = (message: string) => console.log(message);

const { SHOPIFY_APPS: apps, ENCRYPTION_KEY: encryptionKey } = config;
const { SHOPIFY_PAID_APP: clientId, SHOPIFY_PLANS: plans } = config;
const { SHOPIFY_PARTNER_ID: partnerId, SHOPIFY_PARTNER_TOKEN: partnerToken } = config;
const shopify =
  apps && encryptionKey
    ? createShopify({
        pool: shopifyDatabase,
        webhookPool: database,
        apps,
        encryptionKey,
        publicUrl: config.PUBLIC_URL,
        orderOf: createMerchandisedOrder({
          catalog: createCatalog(shopifyDatabase),
          ruleSets: createRuleSets(shopifyDatabase),
          engine: search,
          turns,
        }),
        paidApp:
          clientId && plans && partnerId && partnerToken
            ? { clientId, plans, partner: { id: partnerId, token: partnerToken } }
            : undefined,
        log,
      })
    : undefined;

const webhooks = encryptionKey && createWebhooks(database, createVault(encryptionKey));

const { PUBLIC_URL: publicUrl, SMTP_URL: smtpUrl, EMAIL_FROM: emailFrom } = config;
const { GOOGLE_CLIENT_ID: googleId, GOOGLE_CLIENT_SECRET: googleSecret } = config;
const signIn = createSignIn(database, hasLeft);
const events = createEvents(eventDatabase, config.MAX_EVENTS_PER_DAY);
const usage = createUsage(eventDatabase);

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
  hasIndex: async (storeId) => {
    const indexes = await search.readIndexes(storeId);
    return indexes.get(storeId)?.live !== undefined;
  },
  api: {
    engine: search,
    keys: {
      ...createKeys(database),
      findOwner: createKeys(keyDatabase, hasLeft).findOwner,
      // The searches must not wait for this one.
      markLive: createKeys(eventDatabase).markLive,
    },
    people: createPeople(database),
    markets: { ...createMarkets(database), read: createMarkets(keyDatabase).read },
    catalog: createCatalog(database),
    ruleSets: {
      ...createRuleSets(database),
      readNewer: createRuleSets(keyDatabase).readNewer,
    },
    events,
    reports: createReports(database),
    usage: { count: usage.count, read: createUsage(database).read },
    turns,
    webhooks,
    collectionOrders: shopify?.collectionOrders,
    orderTracking: shopify?.orderTracking,
    billing: shopify?.billing,
    webhooksToPrivate: config.WEBHOOKS_TO_PRIVATE_ADDRESSES === "true",
    trustedProxies: config.TRUSTED_PROXIES,
    maxEventsPerDay: config.MAX_EVENTS_PER_DAY,
  },
  signIn:
    publicUrl && smtpUrl && emailFrom
      ? {
          signIn,
          sendEmail: createEmailSender(smtpUrl, emailFrom),
          google:
            googleId && googleSecret ? createGoogle(googleId, googleSecret, publicUrl) : undefined,
          publicUrl,
        }
      : undefined,
  log,
  // As for a migration, the message of a database error can contain data, but its code cannot.
  onError: (error) =>
    console.error("A request failed:", (error as { code?: string }).code ?? error.message),
});

const server = serve({ fetch: app.fetch, port: config.PORT }, ({ port }) =>
  console.log(`Primrow listens on port ${port}`),
);

const stopping = new AbortController();
// The answer to a request from before the stop does not tell the client to close its connection. We do
// not call `closeIdleConnections` again for this: Node sees a connection as idle after `response.end()`,
// so it cuts a large answer that a slow client still reads. `server.close()` does this one time too.
(server as Server).on("request", ({ socket }, response) => {
  response.once("finish", () => stopping.signal.aborted && socket.destroySoon());
});
const shopifyJobs = shopify?.runJobs({ signal: stopping.signal, log });
const indexer = runIndexer({
  pool: indexerDatabase,
  engine: search,
  signal: stopping.signal,
  log,
});

const webhookJobs =
  webhooks &&
  runInThread(new URL("./webhook-thread.ts", import.meta.url), {
    name: "webhooks",
    signal: stopping.signal,
    log,
  });

/** The engine can start after the server, and can get more processors later. */
async function followEngine(signal: AbortSignal) {
  let isLogged = false;
  while (!signal.aborted) {
    const processors = await search.countProcessors().catch((error: Error) => {
      if (!isLogged) log(`The engine did not tell its number of processors: ${error.message}`);
      isLogged = true;
      return 0;
    });
    if (processors) turns.changeLimits(limitsFor(processors));
    await sleep(processors ? 60_000 : 2000, undefined, { signal, ref: false }).catch(() => {});
  }
}
void followEngine(stopping.signal);

/** Does a small task now, and then again and again. The time starts when the last run ends. */
function repeat(minutes: number, task: string, run: () => Promise<unknown>) {
  const attempt = async () => {
    await run().catch((error: Error & { code?: string }) => {
      log(`The server did not ${task}: ${error.code ?? error.name}`);
    });
    setTimeout(attempt, minutes * 60_000).unref();
  };
  void attempt();
}
repeat(60, "delete the old sessions", signIn.forgetExpired);
repeat(60, "delete the old events", async () => {
  await events.forgetOld();
  await limitKeptEvents(eventDatabase, config.MAX_KEPT_EVENTS, log);
});
// Also without the settings for the paid app, because this server is then the only one that ends the stops.
repeat(1, "start the search of the stores that need no plan", () =>
  endOldStops(database, config.SHOPIFY_PAID_APP),
);
// Also without `shopify`, because the operator can remove the last app before its store is deleted.
repeat(60, "delete the stores without the app", () =>
  deleteRemovedStores(shopifyDatabase, { signal: stopping.signal, log }),
);
const reports = createReports(eventDatabase, {
  log,
  // Ten full days in which each search has a different text.
  maxRecentLines: 10 * config.MAX_EVENTS_PER_DAY,
});
repeat(10, "count the searches", reports.refresh);
/** A server that stops without a warning loses the searches of 10 seconds from the count. */
repeat(1 / 6, "save the number of searches", usage.save);

/** Docker kills a container after 10 seconds. */
const MAX_STOP_MS = 5000;

async function stop() {
  if (stopping.signal.aborted) return;
  stopping.abort();
  // Else a client that sends its next request immediately, such as a proxy, keeps its connection until
  // the end, and the server then cuts its requests.
  server.prependListener("request", (_: unknown, response: ServerResponse) => {
    response.setHeader("connection", "close");
  });
  // An import can wait for a long statement, and the indexer for the search engine. The next server
  // continues their work, as after a crash.
  setTimeout(() => process.exit(), MAX_STOP_MS).unref();
  // The other parts must stop also when this fails.
  const saveUse = () =>
    usage.save().catch(() => log("The server did not save the number of the last searches"));
  await Promise.all([
    // One client can hold its connection until the end, so the first save does not wait for it.
    saveUse(),
    new Promise((resolve) => server.close(resolve)).then(saveUse),
    shopifyJobs,
    indexer,
    webhookJobs,
  ]);
  const pools = [database, keyDatabase, shopifyDatabase, indexerDatabase, eventDatabase];
  await Promise.all([...pools.map((pool) => pool.end()), search.close()]);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
