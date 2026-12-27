// Makes the store of the demo, and writes its settings in the form of a file `.env`. With
// DEMO_STORE_ID, it brings that store back to its first state.
import {
  createCatalog,
  createKeys,
  createMarkets,
  createRuleSets,
  createStoreFilters,
  inTransaction,
  type KeyType,
  migrate,
  type StoreId,
  tryLock,
} from "@primrow/core";
import pg from "pg";
import { filters, MARKET, products, published } from "./catalogue.ts";

const KEY_SETTINGS = { VITE_PRIMROW_KEY: "public", PRIMROW_SECRET_KEY: "secret" } as const;

/** The market of the demo is the mark of its stores, so a store must never exist without it. */
const createStore = (pool: pg.Pool) =>
  inTransaction(pool, async (client) => {
    const catalog = createCatalog(pool);
    const storeId = await catalog.createStore({ defaultLocale: "en" }, client);
    await catalog.forStore(storeId, client).saveMarkets([MARKET], MARKET.countries[0]);
    return storeId;
  });

/** A wrong ID must not replace the products of a merchant. */
async function requireDemoStore(pool: pg.Pool, storeId: StoreId) {
  if (!(await createCatalog(pool).forStore(storeId).readDefaultLocale())) {
    throw new Error(`The store ${storeId} does not exist`);
  }
  const markets = await createMarkets(pool).list(storeId);
  if (!markets.some(({ id }) => id === MARKET.id)) {
    throw new Error(`The store ${storeId} is not a store of the demo`);
  }
}

/** Only a new key can replace a lost one, because the database has only the hash of a secret key. */
async function writeMissingKeys(pool: pg.Pool, storeId: StoreId) {
  const keys = createKeys(pool);
  const isUsable = async (key: string, type: KeyType) => {
    const owner = await keys.findOwner(key);
    return owner?.storeId === storeId && owner.type === type;
  };
  for (const [setting, type] of Object.entries(KEY_SETTINGS)) {
    if (await isUsable(process.env[setting] ?? "", type)) continue;
    const { key } = await keys.create(storeId, { type, name: "Demo" });
    console.log(`${setting}=${key}`);
  }
}

async function writeContents(pool: pg.Pool, storeId: StoreId) {
  const store = createCatalog(pool).forStore(storeId);
  const { rows } = await pool.query("select now()");
  await store.saveMarkets([MARKET], MARKET.countries[0]);
  await store.saveProducts(products);
  await store.completeMarkets();
  await store.removeNotSavedSince(rows[0].now);
  await createStoreFilters(pool).save(storeId, filters);

  const ruleSets = createRuleSets(pool);
  const { version } = await ruleSets.saveDraft(storeId, published);
  await ruleSets.publish(storeId, version);
}

async function seed(pool: pg.Pool) {
  await migrate(pool);
  // Docker Compose gives an empty text for a setting that does not exist.
  const known = process.env.DEMO_STORE_ID?.toLowerCase() as StoreId | undefined;
  if (known) await requireDemoStore(pool, known);
  const storeId = known || (await createStore(pool));

  const lock = await tryLock(pool, "import", storeId);
  if (!lock) throw new Error(`A different run changes the store ${storeId} now`);
  try {
    // After a failure, the next run can continue with this store.
    console.log(`DEMO_STORE_ID=${storeId}`);
    await writeContents(pool, storeId);
    await writeMissingKeys(pool, storeId);
  } finally {
    await lock.release();
  }
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is missing. It is the address of the database.");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString });
// Without a listener, a lost connection stops the process. The active query also rejects.
pool.on("error", () => {});
try {
  await seed(pool);
} catch (error) {
  const { message, code } = error as Error & { code?: string };
  // A refused connection has a code and no message.
  console.error(message || code);
  process.exitCode = 1;
} finally {
  await pool.end();
}
