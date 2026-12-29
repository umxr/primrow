import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { writeText } from "../../../tests/acceptance/letters.ts";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { createCatalog, migrate } from "./index.ts";

let database: TestDatabase;
let pool: Pool;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url, statement_timeout: 3000 });
  await migrate(pool);
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

/** Only the server writes these values, or they permit only letters of ASCII. */
const SHORT_VALUES = [
  "api_key.public_key",
  "api_key.type",
  "collection.default_locale",
  "event.locale",
  "event.type",
  "market.countries",
  "market.currency",
  "migration.name",
  "person.role",
  "product.default_locale",
  "store.default_locale",
  "store.fallback_country",
  "variant_price.currency",
];

// PostgreSQL compares the texts of an index at each write, and the texts of each other column when it
// counts their values for its plans. The order of a language can be very slow for both.
it("compares no text of a merchant or a shopper with the rules of a language", async () => {
  const { rows } = await pool.query<{ column: string }>(
    `select format('%s.%s', attrelid::regclass, attname) as column
     from pg_attribute
     join pg_class on pg_class.oid = attrelid and relnamespace = 'public'::regnamespace
     where attnum > 0 and not attisdropped and (
       relkind = 'r' and attstattarget is distinct from 0 and atttypid = 'jsonb'::regtype
       or relkind = 'r' and attcollation not in (0, '"C"'::regcollation)
       or relkind = 'i' and atttypid = 'jsonb'::regtype
       or relkind = 'i' and attcollation not in (0, '"C"'::regcollation)
     )
     order by 1`,
  );
  const columns = rows.map(({ column }) => column);
  expect(columns.filter((column) => !SHORT_VALUES.includes(column))).toEqual([
    "migration_pkey.name",
  ]);
});

it("counts the values of a catalog in all scripts in a short time", async () => {
  const store = createCatalog(pool).forStore(
    await createCatalog(pool).createStore({ defaultLocale: "en" }),
  );
  await store.saveProducts(
    Array.from({ length: 300 }, (_, at) => ({
      id: `${at}`,
      title: { en: writeText(at) },
      description: { en: "" },
      vendor: writeText(at),
      tags: [writeText(at)],
      images: [],
      publishedIn: [],
      variants: [{ id: `${at}`, sku: writeText(at), available: true, options: [], prices: {} }],
      metafields: {},
    })),
  );
  // As the automatic maintenance does. While it runs, no other table gets it.
  await pool.query("analyze product, variant");
}, 20_000);

it("finds collections with titles in all scripts fast, and in the order of a dictionary", async () => {
  const store = createCatalog(pool).forStore(
    await createCatalog(pool).createStore({ defaultLocale: "en" }),
  );
  const collection = (id: string, title: string) => ({ id, title: { en: title }, productIds: [] });
  const names = ["Zebra", "ärmel", "apple", "Banana", "Éclair", "eagle"];
  await store.saveCollections(names.map((name) => collection(name, name)));
  const page = await store.findCollections({ page: 1, limit: 10 });
  expect(page.collections.map(({ title }) => title)).toEqual(
    // biome-ignore format: one line is easier to compare
    ["apple", "ärmel", "Banana", "eagle", "Éclair", "Zebra"],
  );

  await store.saveCollections(
    Array.from({ length: 300 }, (_, at) => collection(`${at}`, writeText(at))),
  );
  expect((await store.findCollections({ page: 1, limit: 10 })).total).toBe(306);
}, 20_000);
