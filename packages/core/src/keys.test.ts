import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  type Catalog,
  createCatalog,
  createKeys,
  hasKeyFormat,
  type Keys,
  migrate,
} from "./index.ts";
import { MAX_KEYS } from "./keys.ts";

let database: TestDatabase;
let pool: Pool;
let catalog: Catalog;
let keys: Keys;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  catalog = createCatalog(pool);
  keys = createKeys(pool);
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

const newStore = () => catalog.createStore({ defaultLocale: "en" });

it("finds the store of a key, and stores no secret key", async () => {
  const store = await newStore();
  const open = await keys.create(store, { type: "public", name: "Storefront" });
  const secret = await keys.create(store, { type: "secret", name: "Server" });
  expect([open.key, secret.key].every(hasKeyFormat)).toBe(true);
  expect(await keys.findOwner(open.key)).toEqual({
    ...{ id: open.id, type: "public", storeId: store, isLive: false },
  });
  expect(await keys.findOwner(secret.key)).toMatchObject({ type: "secret", storeId: store });
  const { key: _, ...withoutKey } = secret;
  expect(await keys.list(store)).toEqual([open, withoutKey]);
  expect(await database.dump()).not.toContain(secret.key.slice(3));

  for (const wrong of ["", secret.key.slice(0, -1), `pk_${secret.key.slice(3)}`]) {
    expect(await keys.findOwner(wrong), wrong).toBeUndefined();
  }
});

it("remembers only the first use of a key by the shoppers", async () => {
  const store = await newStore();
  const [one, other] = [
    await keys.create(store, { type: "public", name: "Theme" }),
    await keys.create(store, { type: "public", name: "Storefront" }),
  ];
  const time = async () =>
    (await pool.query("select live_at from api_key where id = $1", [one.id])).rows[0].live_at;
  expect(await keys.hasLive(store)).toBe(false);
  await keys.markLive(one.id);
  expect(await keys.hasLive(store)).toBe(true);
  expect(await keys.hasLive(await newStore())).toBe(false);
  const first = await time();
  await keys.markLive(one.id);
  expect(await time()).toEqual(first);
  expect(await keys.findOwner(one.key)).toMatchObject({ isLive: true });
  expect(await keys.findOwner(other.key)).toMatchObject({ isLive: false });
  await keys.remove(store, one.id);
  await keys.markLive(one.id);
});

it("does not wait for another change of the key", async () => {
  const { id, key } = await keys.create(await newStore(), { type: "public", name: "Theme" });
  const other = await pool.connect();
  try {
    await other.query("begin");
    await other.query("select 1 from api_key where id = $1 for update", [id]);
    await keys.markLive(id);
    expect(await keys.findOwner(key)).toMatchObject({ isLive: false });
  } finally {
    await other.query("rollback");
    other.release();
  }
  await keys.markLive(id);
  expect(await keys.findOwner(key)).toMatchObject({ isLive: true });
}, 5000);

it("removes only a key of the same store, and all keys of a deleted store", async () => {
  const [store, other] = [await newStore(), await newStore()];
  const { id, key } = await keys.create(store, { type: "public", name: "Storefront" });
  expect(await keys.remove(other, id)).toBe(false);
  for (const wrong of ["not an ID", "\0", ""]) expect(await keys.remove(store, wrong)).toBe(false);
  expect(await keys.findOwner(key)).toBeDefined();
  expect(await keys.remove(store, id)).toBe(true);
  expect(await keys.remove(store, id)).toBe(false);
  expect(await keys.findOwner(key)).toBeUndefined();

  const last = await keys.create(store, { type: "secret", name: "Server" });
  await catalog.deleteStore(store);
  expect(await keys.findOwner(last.key)).toBeUndefined();
  await expect(keys.create(store, { type: "public", name: "Late" })).rejects.toMatchObject({
    name: "UnknownStoreError",
  });
});

it("keeps the maker of a key after the maker is gone, and has none for an old key", async () => {
  const store = await newStore();
  const old = await keys.create(store, { type: "secret", name: "Old" });
  const next = await keys.create(store, { type: "public", name: "Next", madeBy: { key: old.id } });
  expect(old).not.toHaveProperty("madeBy");
  expect(next.madeBy).toEqual({ type: "key", id: old.id });
  expect((await keys.list(store))[0]).not.toHaveProperty("madeBy");
  await keys.remove(store, old.id);
  expect(await keys.list(store)).toEqual([next]);
  expect(next, "nobody knows the person of the old key").not.toHaveProperty("personId");
});

it("lets only a key that exists make a different key", async () => {
  const store = await newStore();
  const { id } = await keys.create(store, { type: "secret", name: "Server" });
  const next = { type: "secret", name: "Next", madeBy: { key: id } } as const;
  await keys.create(store, next);
  await expect(keys.create(await newStore(), next), "a different store").rejects.toMatchObject({
    name: "UnknownKeyError",
  });
  await keys.remove(store, id);
  await expect(keys.create(store, next)).rejects.toMatchObject({ name: "UnknownKeyError" });
  expect(await keys.list(store)).toHaveLength(1);
});

it("has a limit for the keys of a store, also when they arrive together", async () => {
  const store = await newStore();
  const results = await Promise.allSettled(
    Array.from({ length: MAX_KEYS + 5 }, () =>
      keys.create(store, { type: "public", name: "Test" }),
    ),
  );
  const refused = results.flatMap((result) => (result.status === "rejected" ? result.reason : []));
  expect(refused.map(({ name }) => name)).toEqual(Array(5).fill("KeyLimitError"));
  expect(await keys.list(store)).toHaveLength(MAX_KEYS);
});

it("makes a key while a long save of products is active", async () => {
  const store = await newStore();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await catalog.forStore(store, client).saveProducts([]);
    await keys.create(store, { type: "public", name: "Storefront" });
  } finally {
    await client.query("rollback");
    client.release();
  }
});

it("marks only the secret keys of a store whose merchant left", async () => {
  const [left, stays] = [await newStore(), await newStore()];
  const marked = createKeys(pool, (id) => `${id} = '${left}'`);
  const make = (store: typeof left, type: "public" | "secret") =>
    marked.create(store, { type, name: "Key" });
  const secret = await make(left, "secret");
  expect(await marked.findOwner(secret.key)).toMatchObject({ storeId: left, hasLeft: true });
  for (const { key } of [await make(left, "public"), await make(stays, "secret")]) {
    expect(await marked.findOwner(key)).not.toHaveProperty("hasLeft");
  }
  expect(await keys.findOwner(secret.key)).not.toHaveProperty("hasLeft");
});
