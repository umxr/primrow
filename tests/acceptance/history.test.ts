// UMA-309: a merchant sees who changed the rules, and brings an old version back with one request.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid } from "./shopify-store.ts";

/** Shoppers get a change in less than 10 seconds. */
const IN_TIME = { timeout: 12_000, interval: 200 };
const OWNER = "1";
const EDITOR = "2";

type Author = { type: "person" | "key"; id: string };
interface Version {
  version: number;
  publishedAt: string;
  publishedBy?: Author;
  changedBy: Author[];
  restoredFrom?: number;
}

let database: TestDatabase;
let shopify: FalseShopify;
let server: PrimrowServer;
let shops = 0;
let shop: Shop;

beforeAll(async () => {
  const [postgres, engine] = await Promise.all([startPostgres(), shareOpenSearch()]);
  database = postgres;
  shopify = await startFalseShopify();
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
}, 300_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});
beforeEach(async () => {
  shop = await installShop(server, shopify, `history-${++shops}.myshopify.com`, {
    locales: [{ locale: "en", published: true }],
    markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }],
    definitions: [],
    products: [1, 2, 3].map((id) => ({ id, title: "Shirt" })),
    collections: [],
  });
  expect((await server.openApp(shop.domain, EDITOR)).status).toBe(200);
});

const pin = (id: number) => [{ queries: ["shirt"], pin: [gid("Product", id)] }];
/** Sends a request as a person in the Shopify admin. */
async function as(user: string, method: string, path: string, body?: object) {
  const init = { method, ...(body && { body: JSON.stringify(body) }) };
  const response = await server.asMerchant(shop.domain, `/v1/${path}`, init, user);
  return { status: response.status, body: await response.json() };
}
async function save(user: string, rules: object[]) {
  const { status, body } = await as(user, "PUT", "rules/draft", { rules });
  expect(status).toBe(200);
  return (body as { version: number }).version;
}
async function publish(user: string, version: number) {
  const { status, body } = await as(user, "POST", "rules/publish", { version });
  expect(status).toBe(200);
  return body as Version;
}
const saveAndPublish = async (rules: object[]) => publish(OWNER, await save(OWNER, rules));
const versions = async () =>
  ((await as(OWNER, "GET", "rules/versions")).body as { versions: Version[] }).versions;
const draft = async () => (await as(OWNER, "GET", "rules/draft")).body;
const restore = (version: number, body: object = {}, user = OWNER) =>
  as(user, "POST", `rules/versions/${version}/restore`, body);
const firstForShopper = async () => (await shop.get("search", { q: "shirt" })).products[0]?.id;
async function personOf(user: string): Promise<Author> {
  const { people } = (await as(user, "GET", "people")).body as {
    people: { id: string; isYou: boolean }[];
  };
  return { type: "person", id: people.find(({ isYou }) => isYou)?.id ?? "" };
}
async function secretKey(): Promise<Author> {
  const { keys } = (await as(OWNER, "GET", "keys")).body as {
    keys: { id: string; type: string }[];
  };
  return { type: "key", id: keys.find(({ type }) => type === "secret")?.id ?? "" };
}

it("tells who changed and who published each version", async () => {
  const [owner, editor, key] = [await personOf(OWNER), await personOf(EDITOR), await secretKey()];
  await save(OWNER, pin(1));
  const byKey = await shop.send("PUT", "rules/draft", { rules: pin(2) });
  expect(byKey.status).toBe(200);
  // One person appears one time.
  const last = await save(OWNER, pin(3));
  const first = await publish(EDITOR, last);
  expect(first).toEqual({
    version: last,
    publishedAt: expect.any(String),
    publishedBy: editor,
    changedBy: [owner, key],
  });
  // The same request again changes nothing.
  expect(await publish(OWNER, last)).toEqual(first);

  // The next version has only its own changes.
  const second = await publish(OWNER, await save(EDITOR, pin(1)));
  expect(second).toMatchObject({ publishedBy: owner, changedBy: [editor] });
  expect(await versions()).toEqual([second, first]);
  const read = (await as(OWNER, "GET", `rules/versions/${last}`)).body;
  expect(read).toEqual({ ...first, rules: pin(3) });
  // A key belongs to a server, and it must not read the names of people.
  const forKey = await (await shop.send("GET", "rules/versions")).text();
  expect(JSON.parse(forKey)).toEqual({ versions: [second, first] });
  expect(forKey).not.toMatch(/name|email|example/i);
});

it("brings an old version back with one request", async () => {
  const synonyms = [{ words: ["tee", "shirt"] }];
  const redirects = [{ queries: ["help"], url: "/pages/help" }];
  const all = { rules: pin(2), synonyms, redirects };
  const saved = (await as(OWNER, "PUT", "rules/draft", all)).body as { version: number };
  const old = await publish(OWNER, saved.version);
  const live = await saveAndPublish(pin(3));
  await expect.poll(firstForShopper, IN_TIME).toBe(gid("Product", 3));

  const { status, body } = await restore(old.version, { basedOn: live.version }, EDITOR);
  expect(status).toBe(200);
  const restored = body as Version;
  expect(restored).toEqual({
    version: live.version + 1,
    publishedAt: expect.any(String),
    publishedBy: await personOf(EDITOR),
    changedBy: [],
    restoredFrom: old.version,
  });
  await expect.poll(firstForShopper, IN_TIME).toBe(gid("Product", 2));
  expect(await draft()).toEqual({ version: restored.version, published: true, ...all });
  // The history stays, so the person can also go back again.
  expect(await versions()).toEqual([restored, live, old]);
  expect((await restore(live.version)).status).toBe(200);
  await expect.poll(firstForShopper, IN_TIME).toBe(gid("Product", 3));
});

it("does not remove changes that nobody published, but when the person knows them", async () => {
  const old = await saveAndPublish(pin(1));
  await saveAndPublish(pin(2));
  const version = await save(EDITOR, pin(3));
  const before = [await draft(), await versions()];
  // The person did not see the draft, or saw an older one.
  for (const body of [{}, { basedOn: version - 1 }, { basedOn: version + 1 }]) {
    const refused = await restore(old.version, body);
    expect(refused.status, JSON.stringify(body)).toBe(409);
    expect(refused.body).toEqual({ error: expect.stringMatching(/draft/i) });
  }
  expect([await draft(), await versions()]).toEqual(before);

  // Two people at the same time: one version comes back, one time.
  const answers = await Promise.all(
    [OWNER, EDITOR].map((user) => restore(old.version, { basedOn: version }, user)),
  );
  expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409]);
  expect(await draft()).toEqual({ version: version + 1, published: true, rules: pin(1) });
  // The removed changes are not a part of the next version.
  const next = await saveAndPublish(pin(2));
  expect(next.changedBy).toEqual([await personOf(OWNER)]);
});

it("does not replace a publication that the person did not see", async () => {
  const old = await saveAndPublish(pin(1));
  const seen = await saveAndPublish(pin(2));
  const version = await save(EDITOR, pin(3));
  // The publication does not change the number of the draft.
  await publish(OWNER, version);
  const before = [await draft(), await versions()];
  const late = await restore(old.version, { basedOn: version, replaces: seen.version });
  expect(late.status).toBe(409);
  expect(late.body).toEqual({ error: expect.stringContaining(`version ${version}`) });
  expect([await draft(), await versions()]).toEqual(before);
  expect((await restore(old.version, { replaces: 1.5 })).status).toBe(400);
  // The draft is not a publication.
  const next = await save(EDITOR, pin(2));
  expect((await restore(old.version, { basedOn: next, replaces: next })).status).toBe(409);
  expect((await restore(old.version, { basedOn: next, replaces: version })).status).toBe(200);
});

it("refuses a version that is not in the history", async () => {
  const live = await saveAndPublish(pin(1));
  const version = await save(OWNER, pin(2));
  for (const missing of [version, version + 1, 0]) {
    expect((await restore(missing, { basedOn: version })).status, `${missing}`).toBe(404);
  }
  for (const wrong of [-1, 1.5, 2 ** 31]) expect((await restore(wrong)).status).toBe(400);
  expect((await restore(live.version, { basedon: version })).status).toBe(400);
  const path = `rules/versions/${live.version}/restore`;
  expect((await shop.send("POST", path, {}, shop.publicKey)).status).toBe(403);
  // The version of a different store.
  const other = await installShop(server, shopify, `history-${++shops}.myshopify.com`, {
    ...{ locales: [{ locale: "en", published: true }], definitions: [], collections: [] },
    ...{ markets: [{ id: 1, countries: ["GB"], currency: "GBP", rate: 1 }], products: [] },
  });
  expect((await other.send("POST", path, {})).status).toBe(404);
  await vi.waitFor(async () => expect(await versions()).toEqual([live]));
});
