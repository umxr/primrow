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

const add = (store: StoreId, name: string, email?: string) =>
  inTransaction(pool, (client) => people.add(store, { name, email, ownsAccount: false }, client));
async function storeWithGuest(email: string) {
  const store = await catalog.createStore({ defaultLocale: "en" });
  const owner = await add(store, "Owner");
  const guest = await people.invite(store, { email, role: "editor" }, owner);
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

it("does not mix two people who have the same address", async () => {
  const store = await catalog.createStore({ defaultLocale: "en" });
  const [owner, one, two] = [
    await add(store, "Owner"),
    await add(store, "One", "same@example.com"),
    await add(store, "Two", "Same@example.com"),
  ];
  const permit = (id: string) => people.change(store, id, { role: "editor", signIn: true }, owner);
  expect(await permit(one)).toMatchObject({ signIn: true });
  await expect(permit(two)).rejects.toThrow(PeopleConflictError);
  const session = await start("same@example.com");
  expect(await signIn.findPerson(session, store)).toEqual({ id: one, storeId: store });
  // A change of only the role keeps the permission.
  expect(await people.change(store, one, { role: "viewer" }, owner)).toMatchObject({
    role: "viewer",
    signIn: true,
  });
  expect(await people.findRole(store, one, true)).toBe("viewer");
  expect(await people.findRole(store, two, true)).toBeUndefined();
});

it("ends the access of an invited person together with the store", async () => {
  const { store } = await storeWithGuest("gone@example.com");
  const session = await start("gone@example.com");
  await catalog.deleteStore(store);
  expect(await signIn.read(session)).toEqual({ email: "gone@example.com", stores: [] });
  expect(await signIn.createLink("gone@example.com")).toBeUndefined();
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
  await expect(people.invite(store, invitation, owner)).rejects.toThrow(PeopleConflictError);
});
