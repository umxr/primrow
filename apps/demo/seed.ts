// Makes the store of the demo, and writes its settings in the form of a file `.env`. With
// DEMO_STORE_ID, it brings that store back to its first state.
import {
  createCatalog,
  createKeys,
  createRuleSets,
  createStoreFilters,
  migrate,
  type StoreId,
} from "@primrow/core";
import pg from "pg";
import { filters, MARKET, products, published } from "./catalogue.ts";

const LOCALE = "en";

async function seed(pool: pg.Pool, id: string | undefined) {
  await migrate(pool);
  const catalog = createCatalog(pool);
  // Docker Compose gives an empty text for a setting that does not exist.
  const storeId = (id as StoreId) || (await catalog.createStore({ defaultLocale: LOCALE }));
  const store = catalog.forStore(storeId);
  if (!(await store.readDefaultLocale())) throw new Error(`The store ${storeId} does not exist`);
  // After a failure, the next run can continue with this store.
  console.log(`DEMO_STORE_ID=${storeId}`);

  const { rows } = await pool.query("select now()");
  await store.saveMarkets([MARKET], MARKET.countries[0]);
  await store.saveProducts(products);
  await store.completeMarkets();
  await store.removeNotSavedSince(rows[0].now);
  await createStoreFilters(pool).save(storeId, filters);

  const ruleSets = createRuleSets(pool);
  const { version } = await ruleSets.saveDraft(storeId, published);
  await ruleSets.publish(storeId, version);

  const keys = createKeys(pool);
  if ((await keys.list(storeId)).length > 0) return;
  const { key: publicKey } = await keys.create(storeId, { type: "public", name: "Demo" });
  const { key: secretKey } = await keys.create(storeId, { type: "secret", name: "Demo" });
  console.log(`VITE_PRIMROW_KEY=${publicKey}\nPRIMROW_SECRET_KEY=${secretKey}`);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  await seed(pool, process.env.DEMO_STORE_ID);
} catch (error) {
  const { message, code } = error as Error & { code?: string };
  // A refused connection has a code and no message.
  console.error(message || code);
  process.exitCode = 1;
} finally {
  await pool.end();
}
