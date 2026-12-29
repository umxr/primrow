import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "../../../tests/acceptance/postgres.ts";
import {
  type Catalog,
  createCatalog,
  createPeople,
  createSignIn,
  inTransaction,
  migrate,
  type People,
  PeopleConflictError,
  type SignIn,
  type StoreId,
} from "./index.ts";
import { MAX_PEOPLE } from "./people.ts";

let database: TestDatabase;
let pool: Pool;
let catalog: Catalog;
let people: People;
let signIn: SignIn;

beforeAll(async () => {
  database = await startPostgres();
  pool = new Pool({ connectionString: database.url });
  await migrate(pool);
  catalog = createCatalog(pool);
  people = createPeople(pool);
  signIn = createSignIn(pool);
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await database?.stop();
});

const inApp = (id: string) => ({ id, isOutsidePlatform: false });
const add = (store: StoreId, name: string, email?: string) =>
  inTransaction(pool, (client) => people.add(store, { name, email, ownsAccount: false }, client));
async function storeWithGuest(email: string) {
  const store = await catalog.createStore({ defaultLocale: "en" });
  const owner = await add(store, "Owner");
  const guest = await people.invite(store, { email, role: "editor" }, inApp(owner));
  return { store, owner, guest };
}
const count = async (table: "session" | "sign_in_link") =>
  (await pool.query(`select from ${table}`)).rowCount;
const start = async (email: string) =>
  (await signIn.useLink((await signIn.createLink(email))?.token ?? "")) ?? "no session";

it("refuses an old link and an old session, and forgets their addresses", async () => {
  const { store } = await storeWithGuest("Old@example.com");
  const [link, session] = [
    await signIn.createLink("old@example.com"),
    await start("OLD@example.com"),
  ];
  expect(await signIn.read(session)).toEqual({
    email: "old@example.com",
    stores: [{ id: store, role: "editor" }],
  });
  await signIn.forgetExpired();
  expect([await count("session"), await count("sign_in_link")]).toEqual([1, 1]);

  await pool.query("update session set expires_at = now()");
  await pool.query("update sign_in_link set expires_at = now()");
  expect(await signIn.read(session)).toBeUndefined();
  expect(await signIn.findPerson(session, store)).toBeUndefined();
  expect(await signIn.useLink(link?.token ?? "")).toBeUndefined();
  await signIn.forgetExpired();
  expect([await count("session"), await count("sign_in_link")]).toEqual([0, 0]);
});

it("counts only the links that a person can still use, also for simultaneous requests", async () => {
  await storeWithGuest("many@example.com");
  const make = () => signIn.createLink("many@example.com");
  const links = await Promise.all([1, 2, 3, 4, 5, 6].map(make));
  expect(links.filter(Boolean)).toHaveLength(3);
  await pool.query("update sign_in_link set expires_at = now() where email = 'many@example.com'");
  expect(await make()).toBeDefined();
});

/** Makes each saved email older, and ends its link. */
const passMinutes = async (minutes: number) => {
  await pool.query("delete from sign_in_link");
  await pool.query("update sign_in_email set sent_at = sent_at - $1 * interval '1 minute'", [
    minutes,
  ]);
};

it("sends 20 emails to an address on one day, and then one each hour", async () => {
  await storeWithGuest("daily@example.com");
  const make = () => signIn.createLink("Daily@example.com");
  for (let sent = 0; sent < 20; sent++) {
    // A used link and an old link count too.
    const link = await make();
    if (sent % 2) await signIn.useLink(link?.token ?? "");
    else await pool.query("update sign_in_link set expires_at = now()");
  }
  expect(await make()).toBeUndefined();
  await passMinutes(59);
  expect(await make()).toBeUndefined();
  await passMinutes(1);
  const together = await Promise.all([make(), make(), make()]);
  expect(together.filter(Boolean)).toHaveLength(1);

  await passMinutes(24 * 60 - 1);
  await signIn.forgetExpired();
  expect((await pool.query("select from sign_in_email")).rowCount).toBe(1);
  await passMinutes(1);
  await signIn.forgetExpired();
  expect((await pool.query("select from sign_in_email")).rowCount).toBe(0);
  expect(await make()).toBeDefined();
});

it("does not count an email that the server did not send", async () => {
  await storeWithGuest("failed@example.com");
  for (let tries = 0; tries < 25; tries++) {
    const link = await signIn.createLink("failed@example.com");
    expect(link).toBeDefined();
    await signIn.dropLink(link?.token ?? "");
  }
});

it("always leaves a link that operates, also when a stranger asks for the links of a person", async () => {
  await storeWithGuest("target@example.com");
  let sent = 0;
  // Two days with a request each 5 minutes.
  for (let minute = 0; minute < 2 * 24 * 60; minute += 5) {
    if (await signIn.createLink("target@example.com")) sent++;
    const { rows } = await pool.query(
      "select from sign_in_link where email = 'target@example.com' and expires_at > now()",
    );
    expect(rows.length, `after ${minute} minutes`).toBeGreaterThan(0);
    await pool.query("update sign_in_link set expires_at = expires_at - interval '5 minutes'");
    await pool.query("update sign_in_email set sent_at = sent_at - interval '5 minutes'");
  }
  expect(sent).toBeLessThan(2 * (20 + 24));
});

/** Invites people who never signed in. */
async function storeWithNewPeople(name: string, count: number) {
  const { store, owner } = await storeWithGuest(`${name}0@example.com`);
  const addresses = Array.from({ length: count }, (_, index) => `${name}${index}@example.com`);
  for (const email of addresses.slice(1)) {
    await people.invite(store, { email, role: "viewer" }, inApp(owner));
  }
  return { store, owner, addresses };
}
const linksFor = async (addresses: string[]) => {
  const links = await Promise.all(addresses.map((email) => signIn.createLink(email)));
  return links.filter(Boolean).length;
};

it("sends 100 emails on one day to the new people of a merchant, who can be strangers", async () => {
  const { addresses } = await storeWithNewPeople("new", 40);
  const other = await storeWithGuest("other@example.com");
  expect(await linksFor([...addresses, ...addresses, ...addresses])).toBe(100);
  await pool.query("delete from sign_in_link");
  expect(await linksFor(addresses)).toBe(0);
  expect(await signIn.createLink("other@example.com")).toBeDefined();

  // A different merchant invites the same person.
  const email = addresses[0] ?? "";
  await people.invite(other.store, { email, role: "viewer" }, inApp(other.owner));
  expect(await signIn.createLink(email)).toBeDefined();
  await pool.query("update sign_in_email set sent_at = sent_at - interval '1 day'");
  expect(await linksFor(addresses)).toBe(40);
});

it("does not count the people who proved their address for the limit of the merchant", async () => {
  const { store, owner, addresses } = await storeWithNewPeople("proof", 40);
  const byLink = addresses[0] ?? "";
  const byGoogle = addresses[1] ?? "";
  await start(byLink);
  await signIn.start(byGoogle);
  // The platform verified this address.
  const platform = await add(store, "Pat", "pat@example.com");
  await people.change(store, platform, { signIn: true }, inApp(owner));
  // An address that somebody only invited stays new.
  const guests = addresses.slice(2);
  expect(await linksFor([...guests, ...guests, ...guests])).toBe(99);
  expect(await linksFor([byLink, byGoogle, "pat@example.com"])).toBe(3);

  // A new invitation of an old person needs a new proof.
  const old = (await people.list(store)).find((person) => person.email === byLink);
  await people.remove(store, old?.id ?? "", inApp(owner));
  await people.invite(store, { email: byLink, role: "viewer" }, inApp(owner));
  expect(await signIn.createLink(byLink)).toBeUndefined();
});

it("does not mix two people who have the same address", async () => {
  const store = await catalog.createStore({ defaultLocale: "en" });
  const [owner, one, two] = [
    await add(store, "Owner"),
    await add(store, "One", "same@example.com"),
    await add(store, "Two", "Same@example.com"),
  ];
  const permit = (id: string) =>
    people.change(store, id, { role: "editor", signIn: true }, inApp(owner));
  expect(await permit(one)).toMatchObject({ signIn: true });
  await expect(permit(two)).rejects.toThrow(PeopleConflictError);
  const session = await start("same@example.com");
  expect(await signIn.findPerson(session, store)).toEqual({ id: one, storeId: store });
  // A change of only the role keeps the permission.
  expect(await people.change(store, one, { role: "viewer" }, inApp(owner))).toMatchObject({
    role: "viewer",
    signIn: true,
  });
  expect(await people.findRole(store, { id: one, isOutsidePlatform: true })).toBe("viewer");
  expect(await people.findRole(store, { id: two, isOutsidePlatform: true })).toBeUndefined();
});

it("permits two people whose addresses only look the same", async () => {
  const store = await catalog.createStore({ defaultLocale: "en" });
  const owner = await add(store, "Owner");
  // The second address starts with the Kelvin sign.
  for (const email of ["kim@example.com", "\u212Aim@example.com"]) {
    const id = await add(store, "Kim", email);
    const changes = { role: "editor", signIn: true } as const;
    expect(await people.change(store, id, changes, inApp(owner))).toMatchObject({ signIn: true });
    expect((await signIn.createLink(email))?.email).toBe(email);
  }
});

it("ends the access of an invited person together with the store", async () => {
  const { store } = await storeWithGuest("gone@example.com");
  const session = await start("gone@example.com");
  await catalog.deleteStore(store);
  expect(await signIn.read(session)).toBeUndefined();
  expect(await signIn.createLink("gone@example.com")).toBeUndefined();
});

it("keeps the session of an address while a different store permits it", async () => {
  const [one, two] = [
    await storeWithGuest("both@example.com"),
    await storeWithGuest("Both@example.com"),
  ];
  const session = await start("both@example.com");
  const stores = async () => (await signIn.read(session))?.stores.map(({ id }) => id);
  expect((await stores())?.toSorted()).toEqual([one.store, two.store].toSorted());
  await people.remove(one.store, one.guest.id, inApp(one.owner));
  expect(await stores()).toEqual([two.store]);
  await people.change(two.store, two.guest.id, { role: "viewer" }, inApp(two.owner));
  expect(await stores(), "a change of only the role").toEqual([two.store]);
  await signIn.createLink("both@example.com");
  await people.change(two.store, two.guest.id, { role: "viewer", signIn: false }, inApp(two.owner));
  const { rows } = await pool.query(
    "select email from session union all select email from sign_in_link",
  );
  expect(rows).not.toContainEqual({ email: "both@example.com" });
});

it("brings no old session or link back, also when two stores end the access at the same time", async () => {
  const { store, owner, guest } = await storeWithGuest("back@example.com");
  const session = await start("back@example.com");
  const link = await signIn.createLink("back@example.com");
  /** Two transactions at the same time each see the permission of the other one, and keep the rows. */
  const keep = async (table: string, work: () => Promise<unknown>) => {
    await pool.query(
      `create table kept_${table} as select * from ${table} where email = 'back@example.com'`,
    );
    await work();
    await pool.query(`insert into ${table} select * from kept_${table}`);
    await pool.query(`drop table kept_${table}`);
  };
  await keep("session", () =>
    keep("sign_in_link", () => people.remove(store, guest.id, inApp(owner))),
  );
  expect(await signIn.read(session)).toBeUndefined();

  const invitation = { email: "Back@example.com", role: "editor" } as const;
  const again = await people.invite(store, invitation, inApp(owner));
  expect(await signIn.read(session)).toBeUndefined();
  expect(await signIn.useLink(link?.token ?? "")).toBeUndefined();

  const next = await start("back@example.com");
  const change = (signIn: boolean) =>
    people.change(store, again.id, { role: "editor", signIn }, inApp(owner));
  await keep("session", () => change(false));
  await change(true);
  expect(await signIn.read(next)).toBeUndefined();

  // The cleanup deletes the addresses that no store permits.
  await start("back@example.com");
  await keep("session", () => change(false));
  await signIn.forgetExpired();
  expect((await pool.query("select from session where email = 'back@example.com'")).rowCount).toBe(
    0,
  );
});

it("limits the number of people", async () => {
  const { store, owner } = await storeWithGuest("first@example.com");
  await pool.query(
    `insert into person (id, organization_id, name, role)
     select gen_random_uuid(), organization_id, 'Many', 'viewer'
     from store, generate_series(3, ${MAX_PEOPLE}) where store.id = $1`,
    [store],
  );
  const invitation = { email: "last@example.com", role: "viewer" } as const;
  await expect(people.invite(store, invitation, inApp(owner))).rejects.toThrow(PeopleConflictError);
});

it("keeps only the other stores of a person when a merchant leaves", async () => {
  const email = "two-merchants@example.com";
  const [one, two] = [await storeWithGuest(email), await storeWithGuest(email)];
  const checked = createSignIn(pool);
  const link = async () => (await checked.createLink(email))?.token;
  const session = (await checked.useLink((await link()) ?? "")) ?? "no session";
  const storesOf = async () => (await checked.read(session))?.stores.map(({ id }) => id);
  expect(await storesOf()).toHaveLength(2);

  const after = createSignIn(pool, (id) => `${id} = '${one.store}'`);
  expect((await after.read(session))?.stores.map(({ id }) => id)).toEqual([two.store]);
  expect(await after.findPerson(session, one.store)).toMatchObject({ hasLeft: true });
  expect(await after.findPerson(session, two.store)).not.toHaveProperty("hasLeft");
  expect(await after.createLink(email)).toBeDefined();

  const none = createSignIn(pool, () => "true");
  expect(await none.createLink(email)).toBeUndefined();
  expect(await none.read(session), "the session is valid, but has no store").toEqual({
    email,
    stores: [],
  });
  expect(await none.read("wrong")).toBeUndefined();
  expect(await storesOf(), "nothing is lost").toHaveLength(2);
});
