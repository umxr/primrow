import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { migrate } from "./migrate.ts";

let database: TestDatabase;
const pools: Pool[] = [];
/** Each server has its own connections. */
function server() {
  const pool = new Pool({ connectionString: database.url });
  pools.push(pool);
  return pool;
}

beforeAll(async () => {
  database = await startPostgres();
}, 120_000);

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await database?.stop();
});

it("applies each migration one time when servers start together, and again later", async () => {
  await Promise.all([server(), server(), server(), server()].map((pool) => migrate(pool)));

  const pool = server();
  const state = async () => ({
    schema: await database.schema(),
    applied: (await pool.query("select name, applied_at from migration order by name")).rows,
  });
  const before = await state();
  expect(before.applied[0]).toMatchObject({ name: "0001_catalog.sql" });
  expect(before.schema.join("\n")).toContain("column public.product.title jsonb");

  await migrate(pool);
  expect(await state()).toEqual(before);
});

it("applies a file of a second package that has the same name, also after a later one", async () => {
  const pool = server();
  await migrate(pool);
  const directory = await mkdtemp(join(tmpdir(), "primrow-"));
  try {
    const second = { prefix: "second/", folder: pathToFileURL(`${directory}/`) };
    await writeFile(join(directory, "0002_later.sql"), "create table later (id text)");
    await migrate(pool, second);
    // Two branches can add files, and the one with the lower number can come last.
    await writeFile(join(directory, "0001_catalog.sql"), "create table extra (id text)");
    await migrate(pool, second);
    await migrate(pool, second);
  } finally {
    await rm(directory, { recursive: true });
  }
  expect((await database.schema()).join("\n")).toContain("column public.extra.id text");
});

/** A database of an older server, which has only the files before `first`. */
async function startOlder(first: string) {
  const other = await startPostgres();
  const pool = new Pool({ connectionString: other.url });
  const directory = await mkdtemp(join(tmpdir(), "primrow-"));
  const stop = async () => {
    await pool.end();
    await rm(directory, { recursive: true });
    await other.stop();
  };
  try {
    const all = new URL("../migrations/", import.meta.url);
    for (const file of await readdir(all)) {
      if (file < first) await cp(new URL(file, all), join(directory, file));
    }
    await migrate(pool, { prefix: "", folder: pathToFileURL(`${directory}/`) });
  } catch (error) {
    await stop();
    throw error;
  }
  return { pool, stop };
}

/**
 * Applies the files from `first` while an older server is in the middle of a transaction. The files
 * wait for its first statement, and its second one must not wait for them.
 */
async function migrateDuring(
  first: string,
  [start, table, end]: [string, string, string],
  examine = async (_: Pool) => {},
) {
  const { pool, stop } = await startOlder(first);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(start);
    const migration = migrate(pool);
    migration.catch(() => {});
    const isWaiting = async () =>
      (
        await pool.query(
          `select from pg_locks where relation = '${table}'::regclass and not granted`,
        )
      ).rowCount === 1;
    while (!(await isWaiting())) await sleep(20);
    await client.query(end);
    await client.query("commit");
    await migration;
    await examine(pool);
  } finally {
    client.release(true);
    await stop();
  }
}

it(
  "adds the inviters while an older server deletes the keys and then the people of a store",
  () => migrateDuring("0025", ["delete from api_key", "api_key", "delete from person"]),
  30_000,
);

it(
  "changes the events while an older server saves some, which reads the number of the day first",
  () =>
    migrateDuring("0028", [
      "select from event_day",
      "event_day",
      "delete from event; delete from event_day",
    ]),
  30_000,
);

it("moves the filters into the rules while an older server saves some", () => {
  const id = randomUUID();
  const save = `insert into store (id, default_locale) values ('${id}', 'en');
      insert into store_filters (store_id, filters) values ('${id}', '[{"name":"tag"}]')`;
  const publish = `insert into rule_version (store_id, version, content, published_at)
      values ('${id}', 7, '{"rules":[]}', now())`;
  return migrateDuring("0032", [save, "store_filters", publish], async (pool) => {
    const { rows } = await pool.query("select version, content from rule_version");
    expect(rows).toEqual([{ version: 7, content: { rules: [], filters: [{ name: "tag" }] } }]);
  });
}, 30_000);

it("puts the filters of each store into all of its versions", { timeout: 30_000 }, async () => {
  const { pool, stop } = await startOlder("0032");
  try {
    const filters = JSON.stringify([
      { name: "vendor" },
      { name: "tag", groups: [{ value: "\u0000 \ud800", labels: { fr: "é" }, values: ["'"] }] },
    ]);
    const SAVED = "2026-05-04T03:02:01.000Z";
    /** The versions are the published ones and then the draft. */
    async function addStore(ofStore: string | undefined, published: number[], draft?: number) {
      const id = randomUUID();
      await pool.query("insert into store (id, default_locale) values ($1, 'en')", [id]);
      if (ofStore) {
        await pool.query(
          "insert into store_filters (store_id, filters, saved_at) values ($1, $2, $3)",
          [id, ofStore, SAVED],
        );
      }
      for (const version of [...published, ...(draft ? [draft] : [])]) {
        await pool.query(
          "insert into rule_version (store_id, version, content, published_at) values ($1, $2, $3, $4)",
          [id, version, contentOf(version), version === draft ? null : SAVED],
        );
      }
      return async () =>
        (
          await pool.query<{ version: number; content: string; published_at: Date | null }>(
            `select version, content::text, published_at from rule_version
             where store_id = $1 order by version`,
            [id],
          )
        ).rows.map(({ version, content, published_at }) => ({
          version,
          content: JSON.parse(content),
          publishedAt: published_at?.toISOString(),
        }));
    }
    const rules = (version: number) => [{ name: `\u0000 ${version}`, queries: ["a"], pin: ["1"] }];
    const contentOf = (version: number) => JSON.stringify({ rules: rules(version), synonyms: [] });
    const one = (version: number, isPublished: boolean, ofStore?: string, from = version) => ({
      version,
      content: { ...JSON.parse(contentOf(from)), ...(ofStore && { filters: JSON.parse(ofStore) }) },
      publishedAt: isPublished ? SAVED : undefined,
    });
    const onlyFilters = (version: number) => ({
      version,
      content: { rules: [], filters: JSON.parse(filters) },
      publishedAt: SAVED,
    });

    const readOnlyFilters = await addStore(filters, []);
    const readOnlyDraft = await addStore(filters, [], 3);
    const readFirstDraft = await addStore(filters, [], 1);
    const readAll = await addStore(filters, [2, 5], 6);
    const readPublished = await addStore(filters, [4]);
    const readNoFilters = await addStore(undefined, [1], 2);
    const readEmpty = await addStore("[]", [], 1);
    const readNothing = await addStore("[]", []);
    const kept = async () => (await pool.query("select * from store_filters order by 1")).rows;
    const before = await kept();
    await migrate(pool);

    expect(await readOnlyFilters()).toEqual([onlyFilters(1)]);
    // The draft moves, because the shoppers get the last published version before it.
    expect(await readOnlyDraft()).toEqual([onlyFilters(3), one(4, false, filters, 3)]);
    expect(await readFirstDraft()).toEqual([onlyFilters(1), one(2, false, filters, 1)]);
    expect(await readAll()).toEqual([
      one(2, true, filters),
      one(5, true, filters),
      one(6, false, filters),
    ]);
    expect(await readPublished()).toEqual([one(4, true, filters)]);
    expect(await readNoFilters()).toEqual([one(1, true), one(2, false)]);
    expect(await readEmpty()).toEqual([one(1, false)]);
    expect(await readNothing()).toEqual([]);
    // The older server still reads this table for each search.
    expect(await kept()).toEqual(before);
    expect((await pool.query("select from webhook_message")).rowCount).toBe(0);
  } finally {
    await stop();
  }
});
