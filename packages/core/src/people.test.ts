import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  type Catalog,
  createCatalog,
  createKeys,
  createPeople,
  createVault,
  createWebhooks,
  inTransaction,
  type Keys,
  type Login,
  migrate,
  NotOwnerError,
  type People,
  PeopleConflictError,
  type StoreId,
  UnknownStoreError,
} from "./index.ts";

let database: TestDatabase;
let pool: Pool;
let catalog: Catalog;
let keys: Keys;
let people: People;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  catalog = createCatalog(pool);
  keys = createKeys(pool);
  people = createPeople(pool);
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

const inApp = (id: string) => ({ id, isOutsidePlatform: false });
const inPlatform = { signIn: false, isInvited: false };
const newStore = () => catalog.createStore({ defaultLocale: "en" });
const add = (store: StoreId, name: string, ownsAccount = false) =>
  inTransaction(pool, (client) => people.add(store, { name, ownsAccount }, client));
const countOf = async (table: "organization" | "person", id: string) =>
  (await pool.query(`select from ${table} where id = $1`, [id])).rowCount;
/** Puts a store in the organization of a different one. No product code does this yet. */
async function newStoreBeside(store: StoreId) {
  const next = await newStore();
  const { rows } = await pool.query(
    `update store set organization_id = (select organization_id from store where id = $1)
     where id = $2 returning organization_id as id`,
    [store, next],
  );
  return { next, organization: rows[0].id as string };
}

it("gives a person one role for all stores of the organization, and none for other stores", async () => {
  const store = await newStore();
  const [owner, editor] = [await add(store, "First"), await add(store, "Second")];
  const { next } = await newStoreBeside(store);
  const other = await newStore();
  await add(other, "Other");
  await people.change(next, editor, { role: "viewer" }, inApp(owner));
  for (const each of [store, next]) {
    expect(await people.findRole(each, inApp(owner))).toBe("owner");
    expect(await people.findRole(each, inApp(editor))).toBe("viewer");
    expect(await people.list(each)).toEqual([
      { id: owner, name: "First", role: "owner", ...inPlatform },
      { id: editor, name: "Second", role: "viewer", ...inPlatform },
    ]);
  }
  expect(await people.findRole(other, inApp(owner))).toBeUndefined();
  await expect(people.change(other, owner, { role: "viewer" }, inApp(owner))).rejects.toThrow(
    NotOwnerError,
  );
});

it("deletes the people together with the last store of their organization", async () => {
  const store = await newStore();
  const person = await add(store, "First");
  const { next, organization } = await newStoreBeside(store);
  await catalog.deleteStore(store);
  expect(await people.findRole(next, inApp(person))).toBe("owner");
  await catalog.deleteStore(next);
  expect(await countOf("person", person)).toBe(0);
  expect(await countOf("organization", organization)).toBe(0);
  expect(await catalog.listDeletedStores()).toEqual(expect.arrayContaining([store, next]));
  await expect(add(store, "Late")).rejects.toThrow(UnknownStoreError);
});

it("makes a request that an owner held do nothing after the owner lost the role", async () => {
  const store = await newStore();
  const [first, second] = [await add(store, "First"), await add(store, "Second", true)];
  const third = await add(store, "Third");
  const key = { type: "secret", name: "Server", madeBy: inApp(first) } as const;
  await keys.create(store, key);
  await people.change(store, first, { role: "editor" }, inApp(second));
  await expect(keys.create(store, key)).rejects.toThrow(NotOwnerError);
  await expect(people.change(store, third, { role: "owner" }, inApp(first))).rejects.toThrow(
    NotOwnerError,
  );
  expect(await keys.list(store)).toHaveLength(1);
  await expect(people.change(store, second, { role: "editor" }, inApp(second))).rejects.toThrow(
    PeopleConflictError,
  );
  for (const wrong of ["not an ID", "\0", ""]) {
    expect(await people.change(store, wrong, { role: "editor" }, inApp(second))).toBeUndefined();
  }
});

it("keeps the maker of a key and the inviters after the maker is gone, and has none for a key of Primrow", async () => {
  const store = await newStore();
  const owner = inApp(await add(store, "First"));
  const guest = await people.invite(store, { email: "guest@example.com", role: "owner" }, owner);
  const madeBy = { id: guest.id, isOutsidePlatform: true };
  await keys.create(store, { type: "public", name: "Theme" });
  await keys.create(store, { type: "secret", name: "Server", madeBy });
  expect(await people.remove(store, guest.id, owner)).toBe(true);
  const [theme, server] = await keys.list(store);
  expect(theme).not.toHaveProperty("madeBy");
  expect(server).toMatchObject({
    madeBy: { type: "person", id: guest.id },
    invitedBy: [owner.id],
  });
});

it("keeps the people behind a webhook, and makes none for an owner or a key that is gone", async () => {
  const webhooks = createWebhooks(pool, createVault(randomBytes(32)));
  const url = "https://example.com/";
  const store = await newStore();
  const owner = inApp(await add(store, "First"));
  const guest = await people.invite(store, { email: "guest@example.com", role: "owner" }, owner);
  const person = { id: guest.id, isOutsidePlatform: true };
  const key = await keys.create(store, { type: "secret", name: "Server", madeBy: person });
  const old = await keys.create(store, { type: "secret", name: "Old" });
  const other = await newStore();

  const byPerson = { madeBy: { type: "person", id: guest.id }, ledBy: [owner.id, guest.id] };
  const byKey = { madeBy: { type: "key", id: key.id }, ledBy: [owner.id, guest.id] };
  expect(await webhooks.create(store, url, { person })).toMatchObject(byPerson);
  expect(await webhooks.create(store, url, { keyId: key.id })).toMatchObject(byKey);
  await webhooks.create(store, url, { keyId: old.id });
  await webhooks.create(store, url);
  await expect(webhooks.create(other, url, { keyId: key.id })).rejects.toThrow(UnknownStoreError);

  await people.remove(store, guest.id, owner);
  await keys.remove(store, key.id);
  await expect(webhooks.create(store, url, { person })).rejects.toThrow(NotOwnerError);
  await expect(webhooks.create(store, url, { keyId: key.id })).rejects.toThrow(UnknownStoreError);
  const all = await webhooks.list(store);
  expect(all).toMatchObject([byPerson, byKey, { madeBy: { type: "key", id: old.id } }, {}]);
  expect(all[2], "the server does not know who made the key").not.toHaveProperty("ledBy");
  expect(all[3]).not.toHaveProperty("madeBy");
  expect(all[3]).not.toHaveProperty("ledBy");
});

it("makes a new webhook wait for the deletion of its key", async () => {
  const webhooks = createWebhooks(pool, createVault(randomBytes(32)));
  const store = await newStore();
  const { id } = await keys.create(store, { type: "secret", name: "Server" });
  let made: Promise<unknown> | undefined;
  await inTransaction(pool, async (client) => {
    await client.query("delete from api_key where id = $1", [id]);
    made = webhooks.create(store, "https://example.com/", { keyId: id });
    made.catch(() => {});
    await sleep(300);
  });
  await expect(made).rejects.toThrow(UnknownStoreError);
  expect(await webhooks.list(store)).toEqual([]);
});

it("keeps all who led to an invitation, also when the invited person comes from the platform", async () => {
  const store = await newStore();
  const first = await add(store, "First");
  const invite = async (email: string, by: Login) =>
    (await people.invite(store, { email, role: "owner" }, by)).id;
  const outside = (id: string) => ({ id, isOutsidePlatform: true });
  const second = await invite("second@example.com", inApp(first));
  const third = await invite("third@example.com", outside(second));
  await people.remove(store, second, inApp(first));
  const fourth = await invite("fourth@example.com", outside(third));
  await people.remove(store, third, inApp(first));
  const user = { name: "Fourth", email: "fourth@example.com", ownsAccount: false };
  await inTransaction(pool, (client) => people.add(store, user, client));
  expect(await people.list(store)).toEqual([
    { id: first, name: "First", role: "owner", ...inPlatform },
    {
      ...{ id: fourth, name: "Fourth", email: "fourth@example.com", role: "owner" },
      ...{ signIn: true, isInvited: false, invitedBy: [first, second, third] },
    },
  ]);
});

it("keeps the last giver of a higher role at the end, and never the person", async () => {
  const store = await newStore();
  const [first, second, third] = [
    await add(store, "First"),
    await add(store, "Second"),
    await add(store, "Third"),
  ];
  const raise = async (id: string, by: string, changes: Parameters<People["change"]>[2]) =>
    (await people.change(store, id, changes, inApp(by)))?.raisedBy;
  expect(await raise(second, first, { role: "owner" })).toEqual([first]);
  expect(await raise(third, second, { role: "owner" })).toEqual([first, second]);
  // The first person gets the role back from a person to whom it gave the role.
  expect(await raise(first, third, { role: "editor" })).toBeUndefined();
  expect(await raise(first, third, { role: "owner" })).toEqual([second, third]);
  expect(await raise(third, second, { role: "viewer" })).toBeUndefined();
  expect(await raise(third, second, { role: "editor" })).toEqual([first, second]);
  expect(await raise(third, first, { role: "owner" })).toEqual([second, first]);
  expect(await raise(third, first, { role: "owner" }), "no change").toEqual([second, first]);
  // This person had the role already, and gives the sign-in to nobody else.
  await pool.query("update person set email = 'second@example.com' where id = $1", [second]);
  expect(await raise(second, second, { signIn: true })).toEqual([first]);
});

it("keeps the giver of the role and the giver of the sign-in", async () => {
  const store = await newStore();
  const [first, second] = [await add(store, "First"), await add(store, "Second")];
  const third = await add(store, "Third");
  await pool.query("update person set role = 'owner' where id = $1", [second]);
  await pool.query("update person set email = 'third@example.com' where id = $1", [third]);
  const change = async (changes: Parameters<People["change"]>[2], by: string) =>
    (await people.change(store, third, changes, inApp(by)))?.raisedBy;
  await change({ role: "viewer" }, first);
  expect(await change({ role: "editor" }, first)).toEqual([first]);
  expect(await change({ signIn: true }, second)).toEqual([first, second]);
  expect(await change({ signIn: false }, first), "less access").toEqual([first, second]);
});

it("refuses a higher role when more than 100 people would lead to it", async () => {
  const store = await newStore();
  const [first, second] = [await add(store, "First"), await add(store, "Second")];
  const setCount = (count: number) =>
    pool.query(
      `update person set raised_by = array(select gen_random_uuid() from generate_series(1, $2))
       where id = $1`,
      [first, count],
    );
  await setCount(100);
  await expect(people.change(store, second, { role: "owner" }, inApp(first))).rejects.toThrow(
    PeopleConflictError,
  );
  await expect(
    people.invite(store, { email: "guest@example.com", role: "viewer" }, inApp(first)),
  ).rejects.toThrow(PeopleConflictError);
  expect(await people.change(store, second, { role: "viewer" }, inApp(first))).toMatchObject({
    role: "viewer",
  });
  await setCount(99);
  const raised = await people.change(store, second, { role: "owner" }, inApp(first));
  expect(raised?.raisedBy).toHaveLength(100);
});

it("makes one owner and one organization when two people come at the same time", async () => {
  const store = await newStore();
  let second: Promise<string> | undefined;
  await inTransaction(pool, async (client) => {
    await people.add(store, { name: "First", ownsAccount: false }, client);
    second = add(store, "Second");
    await sleep(200);
  });
  await second;
  expect(await people.list(store)).toMatchObject([
    { name: "First", role: "owner" },
    { name: "Second", role: "editor" },
  ]);
});

it("keeps one owner when two stores of the organization remove the owners at the same time", async () => {
  const store = await newStore();
  const [first, second] = [await add(store, "First"), await add(store, "Second", true)];
  const { next } = await newStoreBeside(store);
  // This transaction is a change of a role that came to the lock first and is not complete.
  let change: Promise<unknown> | undefined;
  await inTransaction(pool, async (client) => {
    await people.add(next, { name: "Third", ownsAccount: false }, client);
    change = people
      .change(store, second, { role: "editor" }, inApp(second))
      .catch((error: Error) => error);
    await sleep(200);
    await client.query("update person set role = 'viewer' where id = $1", [first]);
  });
  expect(await change).toBeInstanceOf(PeopleConflictError);
  expect(await people.findRole(store, inApp(second))).toBe("owner");
});

it("leaves no person of a deleted store, also when a different version or two servers delete", async () => {
  const store = await newStore();
  const person = await add(store, "First");
  // The previous version knows no people.
  await pool.query("delete from store where id = $1", [store]);
  expect(await countOf("person", person)).toBe(0);

  const one = await newStore();
  const last = await add(one, "Last");
  const { next } = await newStoreBeside(one);
  let second: Promise<void> | undefined;
  await inTransaction(pool, async (client) => {
    await catalog.deleteStore(one, client);
    second = catalog.deleteStore(next);
    await sleep(200);
  });
  await second;
  expect(await countOf("person", last)).toBe(0);

  const late = await newStore();
  let deletion: Promise<void> | undefined;
  const first = await inTransaction(pool, async (client) => {
    const id = await people.add(late, { name: "Late", ownsAccount: false }, client);
    deletion = catalog.deleteStore(late);
    await sleep(200);
    return id;
  });
  await deletion;
  expect(await countOf("person", first)).toBe(0);
});
