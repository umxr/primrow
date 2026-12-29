import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createCatalog,
  createRuleSets,
  MAX_VERSIONS,
  migrate,
  type RuleSets,
  StaleVersionError,
  type StoreId,
  UnknownStoreError,
} from "./index.ts";

let database: TestDatabase;
let pool: Pool;
let sets: RuleSets;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  sets = createRuleSets(pool);
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});
const newStore = () => createCatalog(pool).createStore({ defaultLocale: "en" });
const named = (name: string) => ({ rules: [{ name, queries: [name], pin: ["1"] }] });

it("keeps each text of a rule", async () => {
  const store = await newStore();
  const content = named(`Blau \u0000 🧦 "\\ \ud800`);
  await sets.publish(store, (await sets.saveDraft(store, content)).version);
  expect(await sets.readDraft(store)).toEqual({ version: 1, published: true, ...content });
  expect(await sets.readNewer(store, "published")).toEqual({ version: 1, content });
});

it("keeps each text of a filter, also when a save has no filters", async () => {
  const store = await newStore();
  const group = {
    value: "Blau \u0000 🧦",
    labels: { ["__proto__"]: "x", fr: "é" },
    values: ["'", "\ud800"],
  };
  const filters = [{ name: "vendor" }, { name: `option."Co\\lor"`, groups: [group] }];
  await sets.saveDraft(store, { ...named("a"), filters });
  expect(await sets.saveDraft(store, named("b"))).toEqual({
    version: 2,
    published: false,
    ...named("b"),
    filters,
  });
  expect(await sets.readNewer(store, "draft")).toEqual({
    version: 2,
    content: { ...named("b"), filters },
  });
  // The filters come from the last version, and not from a published one that is older.
  await sets.publish(store, 2);
  await sets.saveDraft(store, { ...named("c"), filters: [] });
  expect(await sets.saveDraft(store, named("d"))).toMatchObject({ filters: [] });
  const other = await newStore();
  expect(await sets.saveDraft(other, named("a"))).not.toHaveProperty("filters");
});

it("keeps the filters of a save that comes at the same time", async () => {
  const store = await newStore();
  const filters = [{ name: "vendor" }];
  const saves = Array.from({ length: 10 }, (_, i) =>
    sets.saveDraft(store, i === 3 ? { ...named("a"), filters } : named(`${i}`)),
  );
  await Promise.all(saves);
  expect(await sets.readDraft(store)).toMatchObject({ version: 10, filters });
});

it("sends the content only when it is new", async () => {
  const store = await newStore();
  const empty = { version: 0, content: { rules: [] } };
  expect(await sets.readNewer(store, "published")).toEqual(empty);
  expect(await sets.readNewer(store, "published", 0)).toEqual({ version: 0 });
  await sets.publish(store, (await sets.saveDraft(store, named("a"))).version);
  await sets.saveDraft(store, named("b"));
  expect(await sets.readNewer(store, "published", 0)).toEqual({ version: 1, content: named("a") });
  expect(await sets.readNewer(store, "published", 1)).toEqual({ version: 1 });
  expect(await sets.readNewer(store, "draft", 1)).toEqual({ version: 2, content: named("b") });
  expect(await sets.readNewer(store, "draft", 2)).toEqual({ version: 2 });
  // A backup of the database can bring an old version back.
  expect(await sets.readNewer(store, "published", 7)).toEqual({ version: 1, content: named("a") });
  await createCatalog(pool).deleteStore(store);
  expect(await sets.readNewer(store, "published", 1)).toEqual(empty);
});

it("keeps one draft and the last published versions", { timeout: 60_000 }, async () => {
  const store = await newStore();
  const count = MAX_VERSIONS + 3;
  for (let i = 0; i < count; i++) {
    await sets.saveDraft(store, named("not published"));
    await sets.publish(store, (await sets.saveDraft(store, named(`${i}`))).version);
  }
  const draft = await sets.saveDraft(store, named("draft"));
  const versions = (await sets.listVersions(store)).map(({ version }) => version);
  expect(versions).toEqual(
    Array.from({ length: MAX_VERSIONS }, (_, index) => draft.version - 1 - 2 * index),
  );
  const { rows } = await pool.query("select from rule_version where store_id = $1", [store]);
  expect(rows).toHaveLength(MAX_VERSIONS + 1);
  expect(await sets.readVersion(store, draft.version)).toBeUndefined();
  expect(await sets.readVersion(store, versions.at(-1) as number)).toMatchObject(named("3"));
});

it("keeps no row of a draft that a restore removes, and no more versions than the limit", async () => {
  const store = await newStore();
  const by = { type: "person", id: "1" } as const;
  for (let i = 0; i < MAX_VERSIONS; i++) {
    await sets.publish(store, (await sets.saveDraft(store, named(`${i}`))).version);
  }
  const { version } = await sets.saveDraft(store, named("draft"), { by });
  const restored = await sets.restore(store, 1, { by, basedOn: version });
  expect(restored).toMatchObject({ version: version + 1, restoredFrom: 1, publishedBy: by });
  const { rows } = await pool.query<{ version: number }>(
    "select version from rule_version where store_id = $1 order by version desc",
    [store],
  );
  expect(rows).toHaveLength(MAX_VERSIONS);
  expect(rows[0]).toEqual({ version: version + 1 });
  expect(rows).not.toContainEqual({ version });
  expect(await sets.readVersion(store, 1), "the oldest one went away").toBeUndefined();
  expect(await sets.readVersion(store, version + 1)).toMatchObject(named("0"));
});

it("accepts one of two changes that start from the same draft at the same time", async () => {
  const store = await newStore();
  const { version } = await sets.saveDraft(store, named("a"));
  const results = await Promise.allSettled([
    sets.saveDraft(store, named("b"), { basedOn: version }),
    sets.saveDraft(store, named("c"), { basedOn: version }),
    sets.publish(store, version),
  ]);
  const refused = results.flatMap((one) => (one.status === "rejected" ? [one.reason] : []));
  expect(refused.length).toBeGreaterThan(0);
  expect(refused.every((error) => error instanceof StaleVersionError)).toBe(true);
  expect((await sets.readDraft(store)).version).toBe(version + 1);
});

it("refuses a change of a store that does not exist", async () => {
  const missing = randomUUID() as StoreId;
  await expect(sets.saveDraft(missing, named("a"))).rejects.toThrow(UnknownStoreError);
  await expect(sets.publish(missing, 0)).rejects.toThrow(UnknownStoreError);
  expect(await sets.readDraft(missing)).toEqual({ version: 0, published: false, rules: [] });
});
