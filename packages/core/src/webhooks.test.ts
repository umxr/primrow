import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  createCatalog,
  createRuleSets,
  createVault,
  createWebhooks,
  migrate,
  type StoreId,
  UnknownStoreError,
  type Webhooks,
} from "./index.ts";

const URL = "https://example.com/";
let database: TestDatabase;
let pool: Pool;
let webhooks: Webhooks;
let store: StoreId;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  webhooks = createWebhooks(pool, createVault(randomBytes(32)));
}, 120_000);
afterAll(async () => {
  await pool?.end();
  await database?.stop();
});
beforeEach(async () => {
  await pool.query("delete from webhook");
  store = await createCatalog(pool).createStore({ defaultLocale: "en" });
});

async function publish(of = store) {
  const sets = createRuleSets(pool);
  const { version } = await sets.saveDraft(of, { rules: [] });
  await sets.publish(of, version);
  return version;
}
const take = async () => {
  const [message] = await webhooks.take(1);
  if (!message) throw new Error("No message waits");
  return message;
};
const versionOf = ({ body }: { body: string }) => JSON.parse(body).data.version as number;
/** Seconds until the next attempt. */
async function pause() {
  const { rows } = await pool.query(
    "select extract(epoch from next_attempt_at - clock_timestamp())::float as s from webhook",
  );
  return rows[0].s as number;
}
const goOn = () => pool.query("update webhook set next_attempt_at = clock_timestamp()");

it("gives a message to one server at a time, and again after a crash", async () => {
  await webhooks.create(store, URL);
  await webhooks.create(store, URL);
  expect(await webhooks.take(20)).toEqual([]);
  await publish();
  await publish();
  const taken = (await Promise.all([1, 2, 3, 4].map(() => webhooks.take(1)))).flat();
  expect(taken.map(versionOf)).toEqual([1, 1]);
  expect(new Set(taken.map(({ webhookId }) => webhookId)).size).toBe(2);
  expect(await webhooks.take(20)).toEqual([]);
  // The time in which a crashed server keeps the message is longer than the wait for an answer.
  expect(await pause()).toBeGreaterThan(15);
  await goOn();
  const again = await webhooks.take(20);
  expect(again.map(({ id }) => id).sort()).toEqual(taken.map(({ id }) => id).sort());
  for (const message of again) await webhooks.finish(message, { status: 200 });
  expect((await webhooks.take(20)).map(versionOf)).toEqual([2, 2]);
});

it("waits longer after each failure, and starts again after a success", async () => {
  await webhooks.create(store, URL);
  await publish();
  await publish();
  for (const seconds of [2, 10, 60, 300, 900, 3600, 3600]) {
    await goOn();
    await webhooks.finish(await take(), { error: "No answer" });
    expect(Math.round(await pause())).toBe(seconds);
    expect(await webhooks.take(20)).toEqual([]);
  }
  await goOn();
  await webhooks.finish(await take(), { status: 299 });
  const second = await take();
  expect(versionOf(second)).toBe(2);
  await webhooks.finish(second, { status: 300 });
  expect(Math.round(await pause())).toBe(2);
  expect(await webhooks.list(store)).toMatchObject([
    { waiting: 1, lastAttempt: { status: 300, at: expect.any(Date) } },
  ]);
});

it("keeps a message for 3 days", async () => {
  await webhooks.create(store, URL);
  await publish();
  await publish();
  await pool.query("update webhook_message set created_at = now() - interval '71 hours'");
  await webhooks.finish(await take(), { status: 500 });
  expect(await webhooks.list(store)).toMatchObject([{ waiting: 2 }]);
  await pool.query(
    "update webhook_message set created_at = now() - interval '73 hours' where body like '%\"version\":1}%'",
  );
  await goOn();
  await webhooks.finish(await take(), { status: 500 });
  await goOn();
  expect(versionOf(await take())).toBe(2);
});

it("gives each store only its own messages", async () => {
  const other = await createCatalog(pool).createStore({ defaultLocale: "en" });
  await webhooks.create(other, URL);
  await publish();
  expect(await webhooks.take(20)).toEqual([]);
  await publish(other);
  // The messages go with the store.
  await createCatalog(pool).deleteStore(other);
  expect(await webhooks.take(20)).toEqual([]);
  await expect(webhooks.create(other, URL)).rejects.toThrow(UnknownStoreError);
});

it("stores no readable secret, and refuses to sign with a different key", async () => {
  const { secret } = await webhooks.create(store, URL);
  const { rows } = await pool.query("select * from webhook");
  expect(rows[0].secret.toString("latin1")).not.toContain(secret.slice(6));
  await publish();
  const [message] = await createWebhooks(pool, createVault(randomBytes(32))).take(1);
  expect(() => message?.sign(new Date())).toThrow();
});

it("publishes nothing when it cannot write the message", async () => {
  await webhooks.create(store, URL);
  await pool.query("alter table webhook_message add constraint broken check (false) not valid");
  await expect(publish()).rejects.toThrow("broken");
  await pool.query("alter table webhook_message drop constraint broken");
  expect(await createRuleSets(pool).readDraft(store)).toMatchObject({ published: false });
});
