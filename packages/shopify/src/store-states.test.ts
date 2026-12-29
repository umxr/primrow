import { randomUUID } from "node:crypto";
import { createCatalog, migrate } from "@primrow/core";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import { hasLeft, migrations, readShopStates } from "./index.ts";

let database: TestDatabase;
let pool: Pool;
beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  await migrate(pool, migrations);
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

const PRODUCT = "gid://shopify/Product/1";
const COLLECTION = "gid://shopify/Collection/1";

/** Each value is SQL. The default is a shop whose import is done and that has no changes. */
interface Facts {
  import?: Record<string, string>;
  installations?: Record<string, string>[];
  change?: Record<string, string>;
  /** The access ended, although the server does not delete the store. */
  isClosed?: boolean;
}

async function stateOf({ import: job, installations = [{}], change, isClosed }: Facts) {
  const shop = `${randomUUID()}.myshopify.com`;
  const storeId = await createCatalog(pool).createStore({ defaultLocale: "en" });
  const insert = (table: string, values: Record<string, string>) =>
    pool.query(
      `insert into ${table} (${Object.keys(values)}) values (${Object.values(values).join(", ")})`,
    );
  await insert("shopify_shop", { domain: `'${shop}'`, store_id: `'${storeId}'` });
  for (const [index, values] of installations.entries()) {
    const tokens = values.tokens ?? "''";
    await insert("shopify_installation", {
      ...{ shop: `'${shop}'`, client_id: `'app-${index}'`, scopes: "'{}'", scopes_at: "now()" },
      ...{ confirmed_at: "now()", opened_at: "now()", ...values, tokens },
      access_expires_at: tokens === "null" ? "null" : "now()",
    });
  }
  await insert("shopify_import", {
    ...{ shop: `'${shop}'`, client_id: "'app-0'", run_id: "gen_random_uuid()", attempts: "0" },
    ...{ started_at: "now() - interval '2 hours'", state: `'{"step": "done"}'` },
    ...{ next_import_at: "now() + interval '22 hours'", compared_at: "now()", ...job },
  });
  if (change) {
    await insert("shopify_change", { shop: `'${shop}'`, item_id: `'${PRODUCT}'`, ...change });
  }
  const state = (await readShopStates(pool)).get(storeId);
  const { rows } = await pool.query(
    `select ${hasLeft("store.id")} as "hasLeft" from store where id = $1`,
    [storeId],
  );
  expect(rows, "the access ends for each store that the server deletes").toEqual([
    { hasLeft: isClosed ?? state?.deletionAt !== undefined },
  ]);
  return { ...state, problem: state?.problem?.code, isDelay: state?.problem?.isDelay ?? false };
}
const REMOVED = { tokens: "null", opened_at: "null", removed_at: "now()" };
const ago = (time: string) => `now() - interval '${time}'`;
const removedAgo = (time: string) => ({ confirmed_at: ago(time), removed_at: ago(time) });
/** The merchant changed it 5 hours ago. A large one is due only at its turn. */
const collection = ({ unread_since = "now()", ...change }: Record<string, string>) => ({
  ...{ item_id: `'${COLLECTION}'`, marked_at: ago("5 hours"), due_at: unread_since },
  ...{ unread_since, ...change },
});
const running = `'{"step": "products"}'`;
const failed = (reason: string) => ({ state: `'{"step": "failed", "reason": "${reason}"}'` });

it.each<[string, Facts, string | undefined]>([
  ["a store that is correct", {}, undefined],
  [
    "a long import that makes progress",
    { import: { state: running, started_at: ago("20 hours"), next_attempt_at: "now()" } },
    undefined,
  ],
  [
    "an import that waits for the end of two large ones",
    { import: { state: running, next_attempt_at: ago("50 minutes") } },
    undefined,
  ],
  [
    "an import that no server continues",
    { import: { state: running, next_attempt_at: ago("70 minutes") } },
    "import_late",
  ],
  [
    "an import that needs more than one day",
    { import: { state: running, next_attempt_at: "now()", next_import_at: ago("70 minutes") } },
    "import_late",
  ],
  [
    "an import of each day that is absent",
    { import: { next_import_at: ago("2 hours") } },
    "import_late",
  ],
  [
    "an import with some failures",
    { import: { state: running, next_attempt_at: "now()", attempts: "9" } },
    undefined,
  ],
  [
    "an import without progress",
    { import: { state: running, next_attempt_at: "now()", attempts: "10" } },
    "import_stopped",
  ],
  ["a failed import", { import: failed("unusable_file") }, "import_failed"],
  ["a shop without the Online Store", { import: failed("no_online_store") }, undefined],
  [
    "an old comparison of a shop without the Online Store",
    { import: { ...failed("no_online_store"), compared_at: ago("20 hours") } },
    undefined,
  ],
  ["a new change", { change: { unread_since: ago("9 minutes") } }, undefined],
  ["an old change", { change: { unread_since: ago("11 minutes") } }, "changes_late"],
  [
    "a product that Shopify refuses again and again",
    { change: { unread_since: ago("11 minutes"), due_at: "now() + interval '4 minutes'" } },
    "changes_late",
  ],
  [
    "an old change during an import, which reads it too",
    {
      import: { state: running, next_attempt_at: "now()" },
      change: { unread_since: ago("50 minutes") },
    },
    undefined,
  ],
  [
    "a change that is saved",
    { change: { marked_at: ago("1 hour"), unread_since: "null", due_at: "null" } },
    undefined,
  ],
  [
    "a change that the server gave up",
    { change: { unread_since: ago("1 hour"), due_at: "null", attempts: "12" } },
    "changes_late",
  ],
  [
    "a large collection that waits for its turn",
    { change: collection({ unread_since: "now() + interval '1 hour'" }) },
    undefined,
  ],
  [
    "a large collection whose turn came",
    { change: collection({ unread_since: ago("50 minutes") }) },
    undefined,
  ],
  [
    "a large collection that is late",
    { change: collection({ unread_since: ago("70 minutes") }) },
    "changes_late",
  ],
  [
    "a collection that changes and that Shopify refuses again and again",
    {
      change: collection({
        ...{ unread_since: ago("70 minutes"), marked_at: ago("5 minutes") },
        due_at: "now() + interval '4 minutes'",
      }),
    },
    "changes_late",
  ],
  ["some comparisons without an answer", { import: { compared_at: ago("25 minutes") } }, undefined],
  [
    "no comparison for a long time",
    { import: { compared_at: ago("35 minutes") } },
    "comparison_late",
  ],
  [
    "a removed app",
    {
      installations: [REMOVED],
      import: { ...failed("no_access"), compared_at: ago("40 hours") },
      change: { unread_since: ago("40 hours") },
    },
    undefined,
  ],
  [
    "a lost access without an uninstall",
    { installations: [{ tokens: "null" }], import: { compared_at: ago("40 hours") } },
    "no_access",
  ],
  ["a second app that has access", { installations: [REMOVED, {}] }, undefined],
  ["two removed apps", { installations: [REMOVED, REMOVED] }, undefined],
  [
    "a deletion that is a little late",
    { installations: [{ ...REMOVED, ...removedAgo("7 days 23 hours") }] },
    undefined,
  ],
  [
    "a deletion that is more than one day late",
    { installations: [{ ...REMOVED, ...removedAgo("8 days 1 hour") }] },
    "deletion_late",
  ],
  [
    "a deletion that waits for the second app",
    { installations: [{ ...REMOVED, ...removedAgo("20 days") }, REMOVED] },
    undefined,
  ],
  [
    "an uninstall without its time",
    { installations: [REMOVED, { ...REMOVED, removed_at: "null" }] },
    "no_access",
  ],
  [
    "an uninstall from before the last tokens",
    { installations: [{ ...REMOVED, removed_at: ago("1 minute") }] },
    "no_access",
  ],
  [
    "an opening after the uninstall, as after a restore",
    { installations: [{ ...REMOVED, opened_at: "now()" }], isClosed: true },
    "no_access",
  ],
])("%s", async (_name, facts, problem) => {
  expect((await stateOf(facts)).problem).toBe(problem);
});

it("tells which problems are late work, because a stop of the server also causes them", async () => {
  const late: Facts[] = [
    { import: { next_import_at: ago("2 hours") } },
    { change: { unread_since: ago("11 minutes") } },
    { import: { compared_at: ago("35 minutes") } },
    { installations: [{ ...REMOVED, ...removedAgo("9 days") }] },
  ];
  const others: Facts[] = [
    { import: failed("unusable_file") },
    { import: { state: running, next_attempt_at: "now()", attempts: "10" } },
    { installations: [{ tokens: "null" }] },
  ];
  const areDelays = (facts: Facts[]) =>
    Promise.all(facts.map(async (each) => (await stateOf(each)).isDelay));
  expect(await areDelays(late)).toEqual([true, true, true, true]);
  expect(await areDelays(others)).toEqual([false, false, false]);
});

it("gives the ages in seconds, and no age for work that waits on purpose", async () => {
  const queued = collection({ unread_since: "now() + interval '1 hour'" });
  expect(await stateOf({ change: queued })).toMatchObject({ import: "done", oldestChange: null });
  const state = await stateOf({
    import: { compared_at: ago("120 seconds") },
    change: { unread_since: ago("90 seconds") },
  });
  expect(state.oldestChange).toBeCloseTo(90, -1);
  expect(state.lastComparison).toBeCloseTo(120, -1);
});

it("gives the time of the deletion only for a store that the server deletes", async () => {
  const { deletionAt } = await stateOf({
    installations: [{ ...REMOVED, ...removedAgo("2 days") }, REMOVED],
  });
  const days = ((deletionAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
  expect(days, "it counts from the last app").toBeCloseTo(7, 1);

  // Shopify never confirmed the second app, so its removal has no effect on the time. The app got no
  // answer, or the server stopped before the answer, or it still waits for the answer.
  for (const second of [{ tokens: "null" }, REMOVED]) {
    for (const [firstOpening, daysLeft] of [
      ["'-infinity'", 12],
      ["now() - interval '3 minutes'", 12],
      ["now()", 5],
    ] as const) {
      const unconfirmed = await stateOf({
        installations: [
          { ...REMOVED, ...removedAgo("2 days") },
          { ...second, confirmed_at: "'-infinity'", scopes_at: firstOpening },
        ],
      });
      expect(unconfirmed.problem).toBeUndefined();
      const left = ((unconfirmed.deletionAt?.getTime() ?? 0) - Date.now()) / 86_400_000;
      expect(left).toBeCloseTo(daysLeft, 1);
    }
  }
  for (const installations of [[{}], [REMOVED, {}], [{ tokens: "null" }]]) {
    expect(await stateOf({ installations })).not.toHaveProperty("deletionAt");
  }
});

it("knows that a store without a platform has no merchant who left", async () => {
  await createCatalog(pool).createStore({ defaultLocale: "en" });
  const { rows } = await pool.query(
    `select ${hasLeft("store.id")} as "hasLeft" from store
     where not exists (select from shopify_shop where store_id = store.id)`,
  );
  expect(rows).toEqual([{ hasLeft: false }]);
});
