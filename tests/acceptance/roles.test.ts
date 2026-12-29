// UMA-307: each person who opens the app has a role, and can do only what the role permits.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import {
  type FalseShop,
  type FalseShopify,
  type StaffMember,
  startFalseShopify,
} from "./shopify-server.ts";
import type { TestStore } from "./shopify-store.ts";

type Role = "owner" | "editor" | "viewer";
interface Person {
  id: string;
  name: string;
  email?: string;
  role: Role;
  /** The person who asks. */
  isYou: boolean;
}

const STORE: TestStore = {
  locales: [{ locale: "en", published: true }],
  markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
  definitions: [],
  products: [],
  collections: [],
};
const person = (name: string, changes: Partial<StaffMember> = {}): StaffMember => ({
  first_name: name,
  last_name: "Example",
  email: `${name.toLowerCase()}@example.com`,
  email_verified: true,
  account_owner: false,
  ...changes,
});
/** The user "1" of the false Shopify owns the account. */
const [OWNER, AGENCY, EDA, VIC] = ["1", "2", "3", "4"];

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shops = 0;

beforeAll(async () => {
  [database, shopify] = await Promise.all([startPostgres(), startFalseShopify()]);
  // Without an address, the server has no count of the orders.
  const settings = { PUBLIC_URL: "https://search.example.com" };
  server = await createPrimrowServer(database.url, shopify.url, undefined, settings);
  await server.start();
}, 120_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

async function newShop() {
  const domain = `roles-${++shops}.myshopify.com`;
  const source: FalseShop = shopify.addShop(domain, STORE);
  Object.assign(source.staff, {
    [AGENCY]: person("Agnes"),
    [EDA]: person("Eda"),
    [VIC]: person("Vic"),
  });
  const open = async (user: string) => (await server.openApp(domain, user)).status;
  const send = (user: string, method: string, path: string, body?: unknown) =>
    server.asMerchant(
      domain,
      path,
      { method, ...(body !== undefined && { body: JSON.stringify(body) }) },
      user,
    );
  const people = async (user: string) => {
    const response = await send(user, "GET", "/v1/people");
    expect(response.status).toBe(200);
    return ((await response.json()) as { people: Person[] }).people;
  };
  const rolesFor = async (user: string) =>
    Object.fromEntries((await people(user)).map(({ name, role }) => [name, role]));
  const setRole = async (user: string, name: string, role: string) => {
    const id = (await people(user)).find((each) => each.name === `${name} Example`)?.id;
    return send(user, "PUT", `/v1/people/${id}`, { role });
  };
  return { domain, source, open, send, people, rolesFor, setRole };
}

/** A store with one person for each role. */
async function shopWithRoles() {
  const shop = await newShop();
  for (const user of [OWNER, EDA, VIC]) expect(await shop.open(user)).toBe(200);
  expect((await shop.setRole(OWNER, "Vic", "viewer")).status).toBe(200);
  return shop;
}

describe("the first role of a person", () => {
  it("makes an owner of the person who installs the app, and of the owner of the account", async () => {
    const { open, rolesFor } = await newShop();
    for (const user of [AGENCY, EDA, OWNER]) expect(await open(user)).toBe(200);
    expect(await rolesFor(EDA)).toEqual({
      "Agnes Example": "owner",
      "Eda Example": "editor",
      "Olive Owner": "owner",
    });
  });

  it("makes only one owner when two people open a new store at the same time", async () => {
    const { open, rolesFor } = await newShop();
    expect(await Promise.all([open(EDA), open(VIC), open(AGENCY)])).toEqual([200, 200, 200]);
    const roles = Object.values(await rolesFor(EDA));
    expect(roles.toSorted()).toEqual(["editor", "editor", "owner"]);
  });

  it("keeps the role when the person opens the app again", async () => {
    const { open, rolesFor } = await shopWithRoles();
    expect(await open(VIC)).toBe(200);
    expect(await rolesFor(OWNER)).toMatchObject({ "Vic Example": "viewer" });
  });

  it("gives no access to a person who did not open the app", async () => {
    const { open, send } = await newShop();
    expect(await open(OWNER)).toBe(200);
    expect((await send(EDA, "GET", "/v1/keys")).status).toBe(401);
  });

  it("needs Shopify only for a new person", async () => {
    const { source, open, send } = await newShop();
    expect(await open(OWNER)).toBe(200);
    source.hidesStaff = true;
    expect(await open(OWNER)).toBe(200);
    expect((await send(OWNER, "GET", "/v1/keys")).status).toBe(200);
    expect(await open(EDA)).toBe(502);
    expect((await send(EDA, "GET", "/v1/keys")).status).toBe(401);
    source.hidesStaff = false;
    expect(await open(EDA)).toBe(200);
  });

  it("shows only an email address that Shopify verified", async () => {
    const { source, open, people } = await newShop();
    source.staff[EDA] = person("Eda", { email_verified: false });
    for (const user of [OWNER, EDA]) expect(await open(user)).toBe(200);
    expect(await people(OWNER)).toEqual([
      expect.objectContaining({ name: "Olive Owner", email: "olive@example.com", isYou: true }),
      {
        id: expect.any(String),
        name: "Eda Example",
        role: "editor",
        signIn: false,
        isInvited: false,
        isYou: false,
      },
    ]);
  });
});

describe("the permitted actions", () => {
  const RULES = { rules: [], basedOn: 0 };
  const ID = "6f1b4c1e-0f4e-4d0e-9d43-0c7d3c0f3a11";
  const PLACE = "market=1&locale=en";
  /** Each action, and the roles that can do it. */
  const ACTIONS: [method: string, path: string, body: unknown, roles: Role[]][] = [
    ["GET", "/v1/filters", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/filters/available", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/rules/draft", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/rules/versions", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/rules/versions/1", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/store", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/collections", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/products?id=1", undefined, ["owner", "editor", "viewer"]],
    ["GET", `/v1/preview/search?${PLACE}`, undefined, ["owner", "editor", "viewer"]],
    // It saves nothing, so a person who can only read can also use it.
    ["POST", `/v1/preview/search?${PLACE}`, { rules: [] }, ["owner", "editor", "viewer"]],
    [
      "GET",
      `/v1/preview/collections/${ID}/products?${PLACE}`,
      undefined,
      ["owner", "editor", "viewer"],
    ],
    ["POST", "/v1/rules/draft/check", { synonyms: [] }, ["owner", "editor", "viewer"]],
    ["GET", "/v1/reports/searches", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/collection-orders", undefined, ["owner", "editor", "viewer"]],
    ["PUT", `/v1/collection-orders/${ID}`, undefined, ["owner", "editor"]],
    ["DELETE", `/v1/collection-orders/${ID}`, undefined, ["owner", "editor"]],
    ["GET", "/v1/order-tracking", undefined, ["owner", "editor", "viewer"]],
    ["PUT", "/v1/order-tracking", undefined, ["owner", "editor"]],
    ["DELETE", "/v1/order-tracking", undefined, ["owner", "editor"]],
    ["GET", "/v1/keys", undefined, ["owner", "editor", "viewer"]],
    ["GET", "/v1/people", undefined, ["owner", "editor", "viewer"]],
    ["PUT", "/v1/filters", { filters: [] }, ["owner", "editor"]],
    ["PUT", "/v1/rules/draft", RULES, ["owner", "editor"]],
    ["POST", "/v1/rules/publish", { version: 0 }, ["owner", "editor"]],
    ["POST", "/v1/rules/versions/1/restore", {}, ["owner", "editor"]],
    ["POST", "/v1/keys", { type: "public", name: "Test" }, ["owner"]],
    ["DELETE", `/v1/keys/${ID}`, undefined, ["owner"]],
    ["GET", "/v1/webhooks", undefined, ["owner"]],
    ["POST", "/v1/webhooks", { url: "https://example.com/primrow" }, ["owner"]],
    ["DELETE", `/v1/webhooks/${ID}`, undefined, ["owner"]],
    ["POST", "/v1/people", { email: "guest@example.com", role: "viewer" }, ["owner"]],
    ["DELETE", `/v1/people/${ID}`, undefined, ["owner"]],
    ["PUT", `/v1/people/${ID}`, { role: "editor" }, ["owner"]],
  ];
  let shop: Awaited<ReturnType<typeof shopWithRoles>>;
  beforeAll(async () => {
    shop = await shopWithRoles();
  });

  it.each(ACTIONS)("%s %s", async (method, path, body, permitted) => {
    // This server has no search engine, so a permitted search has no answer.
    const needsEngine = path.startsWith("/v1/preview/") || path === "/v1/filters/available";
    const done = needsEngine ? [503] : [200, 201, 204, 404, 409];
    for (const [role, user] of [
      ["owner", OWNER],
      ["editor", EDA],
      ["viewer", VIC],
    ] as const) {
      const { status } = await shop.send(user, method, path, body);
      if (permitted.includes(role)) expect(done, role).toContain(status);
      else expect(status, role).toBe(403);
    }
  });

  it("has a test for each endpoint of the API that a person can use", async () => {
    const answer = await fetch(`${server.url}/openapi.json`);
    const { paths } = (await answer.json()) as {
      paths: Record<string, Record<string, { security?: object[] }>>;
    };
    const ofPeople = Object.entries(paths).flatMap(([path, methods]) =>
      Object.entries(methods)
        .filter(([, { security }]) => security?.some((scheme) => "shopifyIdToken" in scheme))
        .map(([method]) => `${method.toUpperCase()} ${path}`),
    );
    const tested = ACTIONS.map(
      ([method, path]) =>
        `${method} ${path.replace(/\?.*/, "").replace(ID, "{id}").replace("versions/1", "versions/{version}")}`,
    );
    // These tell only the state of the app, or change only what the person sees.
    const others = [
      "POST /shopify/session",
      "GET /shopify/import",
      "GET /shopify/theme",
      "DELETE /shopify/first-steps",
    ];
    expect(ofPeople.toSorted()).toEqual([...tested, ...others].toSorted());
  });
});

it("refuses a very large body on each endpoint that a person can use", async () => {
  const { send } = await shopWithRoles();
  const answer = await fetch(`${server.url}/openapi.json`);
  const { paths } = (await answer.json()) as {
    paths: Record<string, Record<string, { security?: object[]; requestBody?: object }>>;
  };
  const withBody = Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods)
      .filter(
        ([, one]) => one.requestBody && one.security?.some((name) => "shopifyIdToken" in name),
      )
      .map(([method]) => [method.toUpperCase(), path.replace(/\{\w+\}/, "1")] as const),
  );
  expect(withBody.length).toBeGreaterThan(5);
  const statuses = await Promise.all(
    withBody.map(async ([method, path]) => {
      const { status } = await send(OWNER, method, path, { text: "x".repeat(2_000_000) });
      return [method, path, status];
    }),
  );
  expect(statuses).toEqual(withBody.map((one) => [...one, 413]));
});

describe("a change of a role", () => {
  it("operates immediately, in both directions", async () => {
    const { send, setRole } = await shopWithRoles();
    const save = async () => (await send(VIC, "PUT", "/v1/filters", { filters: [] })).status;
    expect(await save()).toBe(403);
    expect((await setRole(OWNER, "Vic", "editor")).status).toBe(200);
    expect(await save()).toBe(200);
    expect((await setRole(OWNER, "Vic", "viewer")).status).toBe(200);
    expect(await save()).toBe(403);
  });

  it.each([
    ["PUT", "/v1/filters", { filters: [{ name: "vendor" }] }],
    ["PUT", "/v1/rules/draft", { rules: [] }],
    ["POST", "/v1/rules/publish", { version: 1 }],
  ])("also stops a request that the person started before: %s %s", async (method, path, body) => {
    const { domain, send, setRole } = await shopWithRoles();
    expect((await send(EDA, "PUT", "/v1/rules/draft", { rules: [] })).status).toBe(200);
    const inTime = await server.hold(path, method, body, { shop: domain, user: EDA });
    expect(await inTime(), "without a change of the role").toBe(200);
    const late = await server.hold(path, method, body, { shop: domain, user: EDA });
    expect((await setRole(OWNER, "Eda", "viewer")).status).toBe(200);
    expect(await late()).toBe(403);
  });

  it("refuses an unknown role, and keeps one owner", async () => {
    const { open, setRole, people, send, rolesFor } = await newShop();
    for (const user of [AGENCY, EDA]) expect(await open(user)).toBe(200);
    expect((await setRole(AGENCY, "Eda", "admin")).status).toBe(400);
    const noChange = await send(AGENCY, "PUT", "/v1/people/any", {});
    expect([noChange.status, await noChange.json()]).toEqual([
      400,
      { error: "Send a role or signIn" },
    ]);
    expect((await setRole(AGENCY, "Agnes", "viewer")).status).toBe(409);
    expect((await setRole(AGENCY, "Eda", "owner")).status).toBe(200);
    // Two owners who remove each other at the same time cannot leave the store without one.
    const [agnes, eda] = ["Agnes", "Eda"].map(async (name) => {
      const all = await people(EDA);
      return all.find((each) => each.name.startsWith(name))?.id;
    });
    const [agnesId, edaId] = [await agnes, await eda];
    const statuses = await Promise.all([
      send(AGENCY, "PUT", `/v1/people/${edaId}`, { role: "viewer" }),
      send(EDA, "PUT", `/v1/people/${agnesId}`, { role: "viewer" }),
    ]);
    expect(statuses.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(Object.values(await rolesFor(EDA)).filter((role) => role === "owner")).toHaveLength(1);
  });

  it("does not reach the people of a different store", async () => {
    const [one, other] = [await shopWithRoles(), await shopWithRoles()];
    const id = (await other.people(OWNER)).find(({ name }) => name === "Vic Example")?.id;
    const change = await one.send(OWNER, "PUT", `/v1/people/${id}`, { role: "owner" });
    expect(change.status).toBe(404);
    expect(await other.rolesFor(OWNER)).toMatchObject({ "Vic Example": "viewer" });
  });
});

it("shows the people to no API key", async () => {
  const { open, send } = await newShop();
  expect(await open(OWNER)).toBe(200);
  for (const type of ["public", "secret"]) {
    const made = await send(OWNER, "POST", "/v1/keys", { type, name: "Test" });
    const { key } = (await made.json()) as { key: string };
    const headers = { authorization: `Bearer ${key}` };
    expect((await fetch(`${server.url}/v1/people`, { headers })).status, type).toBe(403);
  }
});

it("tells who made each key, also after a person lost the role", async () => {
  const { send, people, setRole } = await shopWithRoles();
  expect((await setRole(OWNER, "Eda", "owner")).status).toBe(200);
  const create = async (name: string, by: (body: object) => Promise<Response>) => {
    const response = await by({ type: "secret", name });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; key: string; madeBy: object };
  };
  const first = await create("First", (body) => send(EDA, "POST", "/v1/keys", body));
  const second = await create("Second", (body) =>
    fetch(`${server.url}/v1/keys`, {
      method: "POST",
      headers: { authorization: `Bearer ${first.key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  expect((await setRole(OWNER, "Eda", "viewer")).status).toBe(200);
  const eda = (await people(OWNER)).find(({ name }) => name === "Eda Example")?.id;
  const makers = [
    { type: "person", id: eda },
    { type: "key", id: first.id },
  ];
  expect([first.madeBy, second.madeBy]).toEqual(makers);
  const { keys } = (await (await send(VIC, "GET", "/v1/keys")).json()) as {
    keys: { name: string; madeBy: object }[];
  };
  expect(keys.map(({ name, madeBy }) => [name, madeBy])).toEqual([
    ["First", makers[0]],
    ["Second", makers[1]],
  ]);
});

it("keeps the person at the start of a chain of keys, also after a key of the chain is gone", async () => {
  const { send, people, setRole } = await shopWithRoles();
  expect((await setRole(OWNER, "Eda", "owner")).status).toBe(200);
  const eda = (await people(OWNER)).find(({ name }) => name === "Eda Example")?.id;
  type MadeKey = { id: string; key: string; name: string; madeBy: object; personId?: string };
  const withKey = (secret: string, method: string, body?: object) =>
    fetch(`${server.url}/v1/keys`, {
      method,
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
  const first = (await (
    await send(EDA, "POST", "/v1/keys", { type: "secret", name: "First" })
  ).json()) as MadeKey;
  const chain = [first];
  for (const name of ["Second", "Third"]) {
    const response = await withKey(chain.at(-1)?.key ?? "", "POST", { type: "secret", name });
    expect(response.status).toBe(201);
    chain.push((await response.json()) as MadeKey);
  }
  const [, second, third] = chain;
  expect(chain.map(({ personId }) => personId)).toEqual([eda, eda, eda]);

  for (const key of [second, first]) {
    expect((await send(OWNER, "DELETE", `/v1/keys/${key?.id}`)).status).toBe(204);
  }
  const answers = [await send(VIC, "GET", "/v1/keys"), await withKey(third?.key ?? "", "GET")];
  for (const answer of answers) {
    const text = await answer.text();
    const { keys } = JSON.parse(text) as { keys: MadeKey[] };
    expect(keys).toMatchObject([
      { name: "Third", madeBy: { type: "key", id: second?.id }, personId: eda },
    ]);
    expect(text, "only the ID of the person").not.toMatch(/Eda|example\.com/);
  }
});

it("stops a request that a server started before the owner deleted its key", async () => {
  const { open, send } = await newShop();
  expect(await open(OWNER)).toBe(200);
  const made = await send(OWNER, "POST", "/v1/keys", { type: "secret", name: "Test" });
  const { id, key } = (await made.json()) as { id: string; key: string };
  const late = await server.hold("/v1/filters", "PUT", { filters: [] }, { key });
  expect((await send(OWNER, "DELETE", `/v1/keys/${id}`)).status).toBe(204);
  expect(await late()).toBe(401);
});

it("writes no name and no email address to the log", () => {
  expect(server.log).not.toMatch(/example\.com|Olive|Agnes|Eda|Vic/);
});
