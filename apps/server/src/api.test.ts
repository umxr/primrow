import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import {
  type Events,
  type KeyOwner,
  type Keys,
  type Markets,
  type People,
  type RuleSets,
  type SignIn,
  type StoreCatalog,
  type StoreId,
  UnknownStoreError,
} from "@primrow/core";
import { type SearchEngine, SearchEngineError, SearchRefusedError } from "@primrow/search";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_LARGE_BYTES } from "./api.ts";
import { createApp } from "./app.ts";
import { MAX_WEBHOOKS_BYTES } from "./shopify.ts";
import { createTurns, limitsFor } from "./turns.ts";

afterEach(() => void vi.useRealTimers());

const storeId = "store" as StoreId;
const publicKey = `pk_${"a".repeat(32)}`;
const secretKey = `sk_${"b".repeat(32)}`;
const owners: Record<string, KeyOwner> = {
  [publicKey]: { id: "1", type: "public", storeId, isLive: false },
  [secretKey]: { id: "2", type: "secret", storeId, isLive: false },
};

/** The session of an owner. */
const person = { cookie: "primrow_session=a", origin: "http://localhost" };
const saveWithKey = {
  method: "PUT",
  headers: { "content-type": "application/json", authorization: `Bearer ${secretKey}` },
  body: `{"rules":[]}`,
};

const noProducts = async () => ({ products: [], total: 0 });
function start({
  search = noProducts,
  complete = async () => [],
  listCollection = noProducts,
  readRules = async () => ({ version: 0, content: { rules: [] } }),
  readDraft = async () => ({ version: 0, published: true, rules: [] }),
  saveDraft = async () => ({ version: 1, published: false, rules: [] }),
  readMarkets = async () => ({ byCountry: new Map() }),
  listMarkets = async () => [],
  markRules = async () => new Map(),
  listFilters = async () => ({ filters: [] }),
  saveEvents = async () => 0,
  store = {},
  ...changes
}: Partial<Keys> &
  Partial<
    Pick<SearchEngine, "search" | "complete" | "listCollection" | "markRules" | "listFilters">
  > & {
    store?: Partial<StoreCatalog>;
    readRules?: RuleSets["readNewer"];
    readDraft?: RuleSets["readDraft"];
    saveDraft?: RuleSets["saveDraft"];
    readMarkets?: Markets["read"];
    listMarkets?: Markets["list"];
    saveEvents?: Events["save"];
  } = {}) {
  const log = vi.fn();
  const onError = vi.fn();
  const keys: Keys = {
    findOwner: async (key) => owners[key],
    list: async () => [],
    create: async (_, { type, name }) => ({
      ...{ type, name, id: "3", key: "sk_new", createdAt: new Date(0) },
    }),
    remove: async () => true,
    markLive: async () => {},
    hasLive: async () => false,
    ...changes,
  };
  const engine = { search, complete, listCollection, markRules, listFilters };
  const catalog = { forStore: () => store as StoreCatalog };
  const turns = createTurns(limitsFor(4), 50);
  const ruleSets = { readNewer: readRules, readDraft, saveDraft } as Partial<RuleSets> as RuleSets;
  const markets = { read: readMarkets, list: listMarkets };
  const people = { findRole: async () => "owner" } as Partial<People> as People;
  const findPerson: SignIn["findPerson"] = async () => ({ id: "4", storeId });
  const signIn = {
    signIn: { findPerson } as Partial<SignIn> as SignIn,
    sendEmail: async () => {},
    publicUrl: "http://localhost",
  };
  const events = { save: saveEvents, forgetOld: async () => {} };
  const reports = { read: vi.fn() };
  const usage = { count: vi.fn(), read: vi.fn() };
  const api = {
    ...{ keys, people, markets, catalog, ruleSets, events, reports, usage },
    ...{ engine, turns },
    maxEventsPerDay: 200_000,
  };
  const app = createApp({ checks: {}, api, signIn, log, onError });
  const read = (parameters: Record<string, string> = {}, path = "/v1/search") =>
    app.request(
      `${path}?${new URLSearchParams({ key: publicKey, market: "uk", locale: "en", ...parameters })}`,
    );
  /** Only a person can make a key. */
  const post = (body: string, headers: Record<string, string> = {}) =>
    app.request("/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json", ...person, ...headers },
      body,
    });
  return { app, read, post, log, onError, usage };
}
const failure = { error: expect.stringMatching(/./) };

it("tells which parameter is wrong, and does not repeat its value", async () => {
  const { read } = start();
  for (const [name, value] of [
    ["q", "secret".repeat(40)],
    ["market", "secret".repeat(40)],
    ["locale", "secret".repeat(10)],
    ["sort", "secret"],
    ["page", "secret"],
    ["page", "1.5"],
    ["page", "-1"],
    ["page", "417"],
    ["limit", "101"],
    ["limit", ""],
  ] as const) {
    const response = await read({ [name]: value });
    expect(response.status, `${name}=${value}`).toBe(400);
    const { error } = (await response.json()) as { error: string };
    expect(error).toContain(name);
    expect(error).not.toContain("secret");
  }
  expect((await read({ page: "416" })).status, "the last page of 24 products").toBe(200);
});

it("tells that a server without a shop platform cannot keep an order", async () => {
  // A 503 tells that a later request can work. The page of the merchant reads the difference.
  const { app } = start();
  for (const [method, path] of [
    ["GET", "/v1/collection-orders"],
    ["PUT", "/v1/collection-orders/1"],
    ["DELETE", "/v1/collection-orders/1"],
  ] as const) {
    const headers = { authorization: `Bearer ${secretKey}` };
    const response = await app.request(path, { method, headers });
    expect(response.status, method).toBe(501);
    expect(await response.json()).toEqual(failure);
  }
});

it("refuses a wrong name of the parameter for the counts", async () => {
  const { read } = start();
  for (const name of ["Count", "count[]", "counts"]) {
    for (const path of ["/v1/search", "/v1/autocomplete"]) {
      const response = await read({ q: "linen", [name]: "vendor" }, path);
      expect(response.status, `${path} ${name}`).toBe(400);
      expect(((await response.json()) as { error: string }).error).toMatch(/count/i);
    }
  }
  const response = await read({ q: "linen", currency: "GBP" });
  expect(response.status, "a storefront can send its other parameters too").toBe(200);
});

it("sends the full search to the engine, and all products without words", async () => {
  const search = vi.fn(async () => ({ products: [], total: 0 }));
  const { read } = start({ search });
  await read({ q: " linen ", sort: "price_desc", page: "3", limit: "10" });
  const all = { market: "uk", locale: "en", filters: [], counts: [], groups: [] };
  const linen = { ...all, text: "linen", sort: "price_desc", page: 3, limit: 10 };
  expect(search).toHaveBeenLastCalledWith(storeId, linen, expect.any(Function));
  await read({ q: " " });
  const everything = { ...all, text: "", sort: "relevance", page: 1, limit: 24 };
  expect(search).toHaveBeenLastCalledWith(storeId, everything, expect.any(Function));
});

it("gives each search of the engine its own turn, also when one request needs many", async () => {
  let running = 0;
  let most = 0;
  const search: SearchEngine["search"] = async (_storeId, _query, inTurn) => {
    const one = async () => {
      most = Math.max(most, ++running);
      await setTimeout(1);
      running--;
    };
    await Promise.all(Array.from({ length: 20 }, () => inTurn?.(one)));
    return { products: [], total: 0 };
  };
  const { read } = start({ search });
  expect((await read()).status).toBe(200);
  expect(most).toBe(limitsFor(4).perStore);
});

it("examines new entries one time after the other, because each check needs the full draft", async () => {
  let running = 0;
  let most = 0;
  const { app } = start({
    readDraft: async () => {
      most = Math.max(most, ++running);
      await setTimeout(1);
      running--;
      return { version: 1, published: false, rules: [] };
    },
  });
  const check = () =>
    app.request("/v1/rules/draft/check", {
      method: "POST",
      headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
      body: JSON.stringify({ redirects: [{ queries: ["delivery"], url: "/pages/delivery" }] }),
    });
  const answers = await Promise.all(Array.from({ length: 20 }, check));
  expect(answers.map(({ status }) => status)).toEqual(Array(20).fill(200));
  expect(most).toBe(1);
});

it("activates only some unsaved rules at the same time, also for small requests", async () => {
  let running = 0;
  let most = 0;
  const { app } = start({
    search: async () => {
      most = Math.max(most, ++running);
      await setTimeout(1);
      running--;
      return { products: [], total: 0 };
    },
  });
  const preview = () =>
    app.request("/v1/preview/search?market=uk&locale=en", {
      method: "POST",
      headers: { authorization: `Bearer ${secretKey}`, "content-type": "application/json" },
      body: JSON.stringify({ rules: [] }),
    });
  const answers = await Promise.all(Array.from({ length: 40 }, preview));
  expect(answers.map(({ status }) => status)).toEqual(Array(40).fill(200));
  expect(most).toBeGreaterThan(1);
  expect(most).toBeLessThanOrEqual(4);
});

it("saves only some changes of a store at the same time, also small ones", async () => {
  let running = 0;
  let most = 0;
  const { app } = start({
    saveDraft: async () => {
      most = Math.max(most, ++running);
      await setTimeout(1);
      running--;
      return { version: 1, published: false, rules: [] };
    },
  });
  const save = () => app.request("/v1/rules/draft", saveWithKey);
  const answers = await Promise.all(Array.from({ length: 40 }, save));
  expect(answers.map(({ status }) => status)).toEqual(Array(40).fill(200));
  expect(most).toBeGreaterThan(1);
  expect(most).toBeLessThanOrEqual(4);
});

it("gives the list of the possible filters its turns, and refuses too many of them", async () => {
  let running = 0;
  let most = 0;
  let wait = 1;
  const listFilters: SearchEngine["listFilters"] = async (_storeId, inTurn) => {
    const one = async () => {
      most = Math.max(most, ++running);
      await setTimeout(wait);
      running--;
    };
    await Promise.all(Array.from({ length: 20 }, () => inTurn?.(one)));
    return { filters: [{ by: "option", name: "x".repeat(300) }], partial: true };
  };
  const { app } = start({ listFilters });
  const headers = { authorization: `Bearer ${secretKey}` };
  const response = await app.request("/v1/filters/available", { headers });
  expect(response.status).toBe(200);
  const { filters, partial } = (await response.json()) as { filters: object[]; partial?: true };
  expect(partial).toBe(true);
  expect(filters, "a store cannot save the long name").toHaveLength(5);
  expect(most).toBe(limitsFor(4).perStore);
  // The last search must wait longer than a request can wait.
  wait = 100;
  const refused = await app.request("/v1/filters/available", { headers });
  expect(refused.status).toBe(429);
  expect(refused.headers.get("retry-after")).toBe("1");
});

it("lets a page on a different origin read each answer of the search, and only of the search", async () => {
  const failures = {
    200: start(),
    400: start({ search: () => Promise.reject(new SearchRefusedError("too_many_clauses")) }),
    500: start({ search: () => Promise.reject(new TypeError("a fault")) }),
    503: start({ search: () => Promise.reject(new SearchEngineError("ConnectionError")) }),
  };
  for (const [status, { read }] of Object.entries(failures)) {
    const response = await read({ q: "linen" });
    expect(response.status).toBe(Number(status));
    expect(response.headers.get("access-control-allow-origin"), status).toBe("*");
    if (status !== "200") expect(await response.json()).toEqual(failure);
  }

  const { app } = start();
  const ask = (path: string, method: string) =>
    app.request(path, {
      method: "OPTIONS",
      headers: {
        origin: "https://shop.example",
        "access-control-request-method": method,
        "access-control-request-headers": "authorization",
      },
    });
  const allowed = await ask("/v1/search", "GET");
  expect(allowed.status).toBe(204);
  expect(allowed.headers.get("access-control-allow-origin")).toBe("*");
  expect(allowed.headers.get("access-control-allow-headers")).toMatch(/authorization/i);
  for (const path of ["/v1/keys", "/v1/keys/1"]) {
    const refused = await ask(path, "DELETE");
    expect(refused.status).toBe(404);
    expect(refused.headers.get("access-control-allow-origin")).toBeNull();
  }
  const list = await app.request("/v1/keys", { headers: { authorization: `Bearer ${secretKey}` } });
  expect(list.status).toBe(200);
  expect(list.headers.get("access-control-allow-origin")).toBeNull();
});

it("gives the engine one filter for each name, and one for the two limits of a range", async () => {
  const search = vi.fn(noProducts);
  const { app } = start({ search });
  const readFilters = (address: string) =>
    app.request(`/v1/search?key=${publicKey}&market=uk&locale=en&${address}`);

  const names = [
    "filter.type=Coats&filter.vendor=A%2CB&filter.vendor=%20C",
    "filter.option.a.b%26c=1&filter.option.__proto__=2&filter.metafield.x.min=3",
    "filter.price.max=9.90&filter.number.x.min.max=-1.5&filter.price.min=0&filter.available=true",
  ];
  expect((await readFilters(names.join("&"))).status).toBe(200);
  expect(search).toHaveBeenLastCalledWith(
    storeId,
    expect.objectContaining({
      filters: [
        { by: "productType", values: ["Coats"] },
        { by: "vendor", values: ["A,B", " C"] },
        { by: "option", name: "a.b&c", values: ["1"] },
        { by: "option", name: "__proto__", values: ["2"] },
        { by: "metafield", name: "x.min", values: ["3"] },
        { by: "price", min: 0, max: 9.9 },
        { by: "number", name: "x.min", max: -1.5 },
        { by: "available" },
      ],
    }),
    expect.any(Function),
  );

  search.mockClear();
  for (const wrong of [
    "filter.price.min=1e3",
    `filter.price.min=${"9".repeat(400)}`,
    "filter.price.max=1&filter.price.min=2",
    "filters.vendor=A",
    "FILTER.VENDOR=A",
    "filter.available=true&filter.available=false",
  ]) {
    const response = await readFilters(wrong);
    expect(response.status, wrong).toBe(400);
    expect(((await response.json()) as { error: string }).error).not.toContain("999");
  }
  expect(search).not.toHaveBeenCalled();
});

it("lists a collection with the same rules as a search", async () => {
  const listCollection = vi.fn(noProducts);
  const { app, read } = start({ listCollection });
  const path = (id: string) => `/v1/collections/${encodeURIComponent(id)}/products`;
  const id = "gid://shop/Collection/1?a=ü%2F";
  const response = await read({}, path(id));
  expect(await response.json()).toEqual({ products: [], total: 0, page: 1 });
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  const all = { collection: id, market: "uk", locale: "en", filters: [], counts: [], groups: [] };
  expect(listCollection).toHaveBeenLastCalledWith(
    storeId,
    {
      ...all,
      sort: "collection",
      page: 1,
      limit: 24,
    },
    expect.any(Function),
  );
  await read({ sort: "price_asc", page: "2", limit: "10" }, path(id));
  expect(listCollection).toHaveBeenLastCalledWith(
    storeId,
    {
      ...all,
      sort: "price_asc",
      page: 2,
      limit: 10,
    },
    expect.any(Function),
  );

  listCollection.mockClear();
  for (const [name, value] of [
    ["sort", "relevance"],
    ["page", "417"],
    ["limit", "101"],
    ["market", "secret".repeat(40)],
  ] as const) {
    const refused = await read({ [name]: value }, path(id));
    expect(refused.status, name).toBe(400);
    expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    const { error } = (await refused.json()) as { error: string };
    expect(error).toContain(name);
    expect(error).not.toContain("secret");
  }
  expect((await read({}, path("x".repeat(201)))).status).toBe(400);
  expect((await read({ key: "pk_wrong" }, path(id))).status).toBe(401);
  expect((await read({ key: secretKey }, path(id))).status, "a secret key in the address").toBe(
    401,
  );
  expect(listCollection).not.toHaveBeenCalled();

  const allowed = await app.request(path(id), {
    method: "OPTIONS",
    headers: { origin: "https://shop.example", "access-control-request-method": "GET" },
  });
  expect(allowed.status).toBe(204);

  const broken = start({ listCollection: () => Promise.reject(new SearchEngineError("no_index")) });
  const later = await broken.read({}, path(id));
  expect(later.status).toBe(503);
  expect(later.headers.get("retry-after")).toBe("5");
});

it("completes a text with the rules of a search", async () => {
  const card = { id: "1", title: "Linen shirt", available: true };
  const complete = vi.fn(async () => [card]);
  const path = "/v1/autocomplete";
  const { app, read } = start({ complete });
  const response = await read({ q: " linen sh " }, path);
  expect(await response.json()).toEqual({ products: [card] });
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  const all = { text: "linen sh", market: "uk", locale: "en" };
  expect(complete).toHaveBeenLastCalledWith(storeId, { ...all, limit: 5 }, expect.any(Function));
  await read({ q: "linen sh", limit: "20" }, path);
  expect(complete).toHaveBeenLastCalledWith(storeId, { ...all, limit: 20 }, expect.any(Function));

  complete.mockClear();
  for (const [name, value] of [
    ["q", " "],
    ["q", "secret".repeat(40)],
    ["market", ""],
    ["locale", "secret".repeat(10)],
    ["limit", "0"],
    ["limit", "21"],
  ] as const) {
    const refused = await read({ q: "linen", [name]: value }, path);
    expect(refused.status, `${name}=${value}`).toBe(400);
    expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    const { error } = (await refused.json()) as { error: string };
    expect(error).toContain(name);
    expect(error).not.toContain("secret");
  }
  expect((await read({}, path)).status, "no text").toBe(400);
  for (const key of ["pk_wrong", secretKey]) {
    expect((await read({ q: "linen", key }, path)).status, key).toBe(401);
  }
  expect(complete).not.toHaveBeenCalled();
  const headers = { authorization: `Bearer ${secretKey}` };
  expect((await app.request(`${path}?q=a&market=uk&locale=en`, { headers })).status).toBe(200);

  for (const [status, error] of [
    [400, new SearchRefusedError("too_many_clauses")],
    [503, new SearchEngineError("no_index")],
  ] as const) {
    const broken = start({ complete: () => Promise.reject(error) });
    const answer = await broken.read({ q: "linen" }, path);
    expect(answer.status).toBe(status);
    expect(answer.headers.get("retry-after")).toBe(status === 503 ? "5" : null);
    expect(await answer.json()).toEqual(failure);
  }
});

it("asks the client to try again when the engine or the database fails, with one line in the log", async () => {
  const noEngine = start({ search: () => Promise.reject(new SearchEngineError("no_index")) });
  const noDatabase = start({ findOwner: () => Promise.reject(new Error("timeout")) });
  for (const { read, log } of [noEngine, noDatabase]) {
    for (let i = 0; i < 20; i++) {
      const response = await read({ q: "linen" });
      expect(response.status).toBe(503);
      expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await response.json()).toEqual(failure);
    }
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls.join()).not.toMatch(/linen|pk_/);
  }
  expect(noEngine.log.mock.calls.join()).toContain("no_index");
});

it("does not use the engine or the database for a request above the limit", async () => {
  const search = vi.fn(async () => ({ products: [], total: 0 }));
  const findOwner = vi.fn(async (key: string) => owners[key]);
  const { read, app } = start({ search, findOwner });
  const responses = await Promise.all(Array.from({ length: 500 }, () => read()));
  const refused = responses.filter(({ status }) => status === 429);
  expect(refused.length).toBeGreaterThan(200);
  expect(search).toHaveBeenCalledTimes(500 - refused.length);
  expect(findOwner).toHaveBeenCalledOnce();
  expect(refused[0]?.headers.get("retry-after")).toBe("1");
  expect(refused[0]?.headers.get("access-control-expose-headers")).toContain("Retry-After");
  expect(await refused[0]?.json()).toEqual(failure);
  const other = await app.request("/v1/keys", {
    headers: { authorization: `Bearer ${secretKey}` },
  });
  expect(other.status, "a different key").toBe(200);
});

it("refuses a new key that is not valid, and does not repeat the request", async () => {
  const { post } = start();
  for (const [status, body, headers] of [
    [400, "{private"],
    [400, `{"type":"private","name":"a"}`],
    [400, `{"type":"public","name":"  "}`],
    [400, `{"type":"public","name":"private\\u0000"}`],
    [400, `{"type":"public","name":"${"private".repeat(20)}"}`],
    [400, `["private"]`],
    [413, `{"type":"public","name":"${"private".repeat(3000)}"}`],
    [415, "private", { "content-type": "text/plain" }],
  ] as const) {
    const response = await post(body, headers);
    expect(response.status, body.slice(0, 50)).toBe(status);
    const answer = await response.json();
    expect(answer).toEqual(failure);
    expect(JSON.stringify(answer)).not.toContain("private");
  }
  expect((await post(`{"type":"secret","name":"Server"}`)).status).toBe(201);
});

it("keeps all large bodies together below 200 MB", () => {
  // The merchants and the shoppers have this memory one time each. A small server has 4 GB, and the search engine needs most of it.
  const { total, perOwner } = MAX_LARGE_BYTES;
  expect(2 * total + MAX_WEBHOOKS_BYTES).toBeLessThan(200_000_000);
  expect(total / perOwner, "stores that can save at the same time").toBeGreaterThanOrEqual(6);
  expect(perOwner / 1_000_000, "large changes of one store together").toBeGreaterThanOrEqual(5);
});

it("refuses a change with a deleted secret key immediately, although it can search for some seconds", async () => {
  const valid = { ...owners };
  const saveDraft = vi.fn<RuleSets["saveDraft"]>();
  const { app } = start({ findOwner: async (key) => valid[key], saveDraft });
  const headers = { authorization: `Bearer ${secretKey}` };
  expect((await app.request("/v1/keys", { headers })).status).toBe(200);
  delete valid[secretKey];
  expect((await app.request("/v1/rules/draft", saveWithKey)).status).toBe(401);
  expect(saveDraft).not.toHaveBeenCalled();
  const search = await app.request("/v1/search?market=uk&locale=en", { headers });
  expect(search.status, "from the cache").toBe(200);
});

it("refuses each use of a secret key after the merchant left, and gives a wrong key no hint", async () => {
  let hasLeft = true;
  const saveDraft = vi.fn<RuleSets["saveDraft"]>();
  const findOwner: Keys["findOwner"] = async (key) => {
    const owner = owners[key];
    return owner && { ...owner, ...(hasLeft && owner.type === "secret" && { hasLeft }) };
  };
  const { app, read } = start({ findOwner, saveDraft });
  const headers = { authorization: `Bearer ${secretKey}` };
  const removed = { error: expect.stringMatching(/removed .*open Primrow/i) };
  for (const answer of [
    await app.request("/v1/keys", { headers }),
    await app.request("/v1/search?market=uk&locale=en", { headers }),
    await app.request("/v1/rules/draft", saveWithKey),
  ]) {
    expect([answer.status, await answer.json()]).toEqual([403, removed]);
  }
  expect(saveDraft).not.toHaveBeenCalled();
  expect((await read()).status, "the shoppers").toBe(200);
  const wrong = { authorization: `Bearer ${secretKey.slice(0, -1)}x` };
  const refused = await app.request("/v1/keys", { headers: wrong });
  expect([refused.status, await refused.json()]).toEqual([401, { error: "The key is not valid" }]);

  // The cache still has the key from before the uninstall.
  hasLeft = false;
  const next = start({ findOwner, saveDraft });
  expect((await next.app.request("/v1/keys", { headers })).status).toBe(200);
  hasLeft = true;
  expect((await next.app.request("/v1/keys", { headers })).status).toBe(403);
});

it("asks the client to try again when the database cannot read or change the keys", async () => {
  const fail = () => Promise.reject(Object.assign(new Error("private"), { code: "ECONNREFUSED" }));
  let isDown = false;
  const { app, post, log, onError } = start({
    list: fail,
    create: fail,
    remove: fail,
    findOwner: (key) => (isDown ? fail() : Promise.resolve(owners[key])),
  });
  const headers = { authorization: `Bearer ${secretKey}` };
  for (isDown of [false, true]) {
    for (const response of [
      await app.request("/v1/keys", { headers }),
      await post(`{"type":"public","name":"a"}`),
      await app.request("/v1/keys/1", { method: "DELETE", headers: person }),
    ]) {
      expect(response.status).toBe(503);
      expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await response.json()).toEqual(failure);
    }
  }
  expect(log.mock.calls).toEqual([[expect.stringMatching(/ECONNREFUSED$/)]]);
  expect(onError).not.toHaveBeenCalled();
});

it("accepts a key in the address only for the products", async () => {
  const { app } = start();
  for (const key of [publicKey, secretKey, "a.b.c"]) {
    expect((await app.request(`/v1/keys?key=${key}`)).status).toBe(401);
  }
});

it("accepts the login of a merchant only for the keys", async () => {
  // Without a platform, no login exists.
  const { app } = start();
  for (const path of ["/v1/keys", "/v1/search?market=uk&locale=en"]) {
    const response = await app.request(path, { headers: { authorization: "Bearer a.b.c" } });
    expect(response.status, path).toBe(401);
  }
});

it("gives the engine the filters and the groups of the store, also while the database is down", async () => {
  const search = vi.fn(noProducts);
  const groups = [{ value: "Blue", values: ["Navy"] }];
  const saved = [{ name: "option.Color", groups }, { name: "price" }];
  const readRules = vi.fn(async (_: StoreId, _state: string, known?: number) =>
    known === 1 ? { version: 1 } : { version: 1, content: { rules: [], filters: saved } },
  );
  vi.useFakeTimers({ toFake: ["performance"] });
  const { read } = start({ search, readRules });
  const color = { by: "option", name: "Color" };
  const counts = [color, { by: "vendor" }, { by: "price" }];
  const query = expect.objectContaining({ counts, groups: [{ filter: color, groups }] });
  const address = `/v1/search?key=${publicKey}&market=uk&locale=en`;
  const { app } = start({ search, readRules });
  for (const isDown of [false, true]) {
    if (isDown) readRules.mockRejectedValue(new Error("no database"));
    const response = await app.request(`${address}&count=option.Color&count=vendor&count=store`);
    expect(response.status).toBe(200);
    expect(search).toHaveBeenLastCalledWith(storeId, query, expect.any(Function));
    vi.advanceTimersByTime(6000);
  }
  expect(readRules).toHaveBeenCalledTimes(2);
  expect((await read({ count: "vendor" })).status, "nobody knows the groups").toBe(503);
});

it("limits the groups of a store, and refuses a broken character", async () => {
  const { app } = start();
  const save = (filters: object[]) =>
    app.request("/v1/rules/draft", {
      ...saveWithKey,
      body: JSON.stringify({ rules: [], filters }),
    });
  const withGroups = (perFilter: number) =>
    ["vendor", "type", "tag", "option.Color"].map((name) => ({
      name,
      groups: Array.from({ length: perFilter }, (_, i) => ({ value: `${i}`, values: ["x"] })),
    }));
  expect((await save(withGroups(25))).status).toBe(200);
  const refused = await save(withGroups(26));
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: "filters: A store can have 100 groups at most" });

  expect((await save([{ name: "option.\u{1f600}" }])).status).toBe(200);
  for (const filter of [
    { name: "option.\ud800" },
    { name: "vendor", groups: [{ value: "\ud800", values: ["x"] }] },
    { name: "vendor", groups: [{ value: "x", values: ["\ud800"] }] },
  ]) {
    expect((await save([filter])).status, JSON.stringify(filter)).toBe(400);
  }
});

it("gives the engine the rules of the text or the collection, also while the database is down", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const search = vi.fn(noProducts);
  const listCollection = vi.fn(noProducts);
  const rule = { queries: ["Shirt"], collections: ["1"], pin: ["a"] };
  const hide = [{ filter: "available", values: ["false"] }, { products: ["b"] }];
  const content = { rules: [rule, { queries: ["shirt!"], pin: ["c", "a"], hide }] };
  const readRules = vi.fn(async (_: StoreId, _state: string, known?: number) =>
    known === 7 ? { version: 7 } : { version: 7, content },
  );
  const { read } = start({ search, listCollection, readRules });
  const none = { hide: [], pin: [], bury: [], boost: [] };
  const all = { by: "id", values: ["b"] };
  const hidden = [{ by: "available", value: false }, all];
  const merged = { ...none, places: [0, 1], pin: ["a", "c"], hide: hidden };
  for (let round = 0; round < 3; round++) {
    // In the second round, the database has no new version.
    if (round === 2) readRules.mockRejectedValue(new Error("no database"));
    for (const [q, rules] of [
      ["SHIRT", merged],
      ["shirts", merged],
      ["red shirt", undefined],
      ["", undefined],
    ] as const) {
      expect((await read({ q })).status).toBe(200);
      const query = expect.objectContaining({ rules });
      expect(search).toHaveBeenLastCalledWith(storeId, query, expect.any(Function));
    }
    expect((await read({}, "/v1/collections/1/products")).status).toBe(200);
    const query = expect.objectContaining({ rules: { ...none, places: [0], pin: ["a"] } });
    expect(listCollection).toHaveBeenLastCalledWith(storeId, query, expect.any(Function));
    vi.advanceTimersByTime(6000);
  }
  expect(readRules).toHaveBeenCalledTimes(3);

  const down = start({ readRules });
  expect((await down.read()).status, "nobody knows the hidden products").toBe(503);
  expect(down.log).toHaveBeenCalledOnce();
});

it("tells the action of each product in a preview, and never to a shopper", async () => {
  const card = (id: string) => ({ id, title: id, available: true });
  const search = async () => ({ products: ["a", "b"].map(card), total: 2 });
  const markRules = vi.fn(async () => new Map([["a", "pin" as const]]));
  const readRules = vi.fn(async (_: StoreId, state: string) => ({
    version: 1,
    content: { rules: state === "draft" ? [{ queries: ["shirt"], pin: ["a"] }] : [] },
  }));
  const { app, read } = start({ search, markRules, readRules });
  const ask = async (q: string, path = "preview/search?", key = secretKey) => {
    const headers = { authorization: `Bearer ${key}` };
    const answer = await app.request(`/v1/${path}q=${q}&market=uk&locale=en`, { headers });
    return { status: answer.status, products: (await answer.json()).products };
  };
  const plain = ["a", "b"].map(card);
  const [pinned, other] = plain;
  expect((await ask("shirt")).products).toEqual([{ ...pinned, rule: "pin" }, other]);
  const rules = { places: [0], hide: [], pin: ["a"], bury: [], boost: [] };
  const query = { ids: ["a", "b"], rules };
  expect(markRules).toHaveBeenCalledExactlyOnceWith(storeId, query, expect.any(Function));
  expect((await ask("hat")).products, "a text without a rule").toEqual(plain);
  expect((await ask("shirt", "search?rules=draft&")).products).toEqual(plain);
  expect((await (await read({ q: "shirt" })).json()).products).toEqual(plain);
  expect((await ask("shirt", undefined, publicKey)).status).toBe(403);
  expect(markRules).toHaveBeenCalledOnce();
});

it("gives a preview of a stopped store to a person, and refuses each key", async () => {
  const findOwner: Keys["findOwner"] = async (key) => {
    const owner = owners[key];
    return owner && { ...owner, isStopped: true };
  };
  const { app } = start({ findOwner });
  const place = "market=uk&locale=en";
  for (const [method, path] of [
    ["GET", `/v1/preview/search?${place}`],
    ["POST", `/v1/preview/search?${place}`],
    ["GET", `/v1/preview/collections/1/products?${place}`],
  ] as const) {
    const ask = (headers: Record<string, string>) =>
      app.request(path, {
        method,
        headers: { "content-type": "application/json", ...headers },
        ...(method === "POST" && { body: JSON.stringify({ rules: [] }) }),
      });
    const refused = await ask({ authorization: `Bearer ${secretKey}` });
    expect([refused.status, refused.headers.get("retry-after")], path).toEqual([503, "5"]);
    expect(await refused.json()).toEqual({ error: expect.stringContaining("stopped") });
    expect((await ask(person)).status, path).toBe(200);
  }
});

it("gives the stop, and its end, to a request that is open at that moment", async () => {
  let isStopped = false;
  const findOwner = vi.fn<Keys["findOwner"]>(async (key) => {
    const owner = owners[key];
    return owner && { ...owner, ...(isStopped && { isStopped }) };
  });
  for (const [before, status] of [
    [false, 503],
    [true, 200],
  ] as const) {
    isStopped = before;
    findOwner.mockClear();
    const { app } = start({ findOwner });
    const body = new TransformStream<Uint8Array, Uint8Array>();
    const answer = app.request("/v1/preview/search?market=uk&locale=en", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${secretKey}` },
      body: body.readable,
      duplex: "half",
    } as RequestInit);
    await vi.waitFor(() => expect(findOwner).toHaveBeenCalledOnce());
    isStopped = !before;
    const writer = body.writable.getWriter();
    await writer.write(new TextEncoder().encode('{"rules":[]}'));
    await writer.close();
    expect((await answer).status).toBe(status);
  }
});

it("refuses a wrong question about the collections and the products", async () => {
  const findCollections = vi.fn(async () => ({ collections: [], total: 0 }));
  const nameProducts = vi.fn(async () => []);
  const { app } = start({ store: { findCollections, nameProducts } });
  const statusOf = async (path: string) => {
    const headers = { authorization: `Bearer ${secretKey}` };
    return (await app.request(`/v1/${path}`, { headers })).status;
  };
  const wrong = ["limit=101", "limit=0", "page=0", "page=1e9", "q=%00", `q=${"a".repeat(201)}`];
  for (const query of wrong) expect(await statusOf(`collections?${query}`), query).toBe(400);
  for (const query of ["", "id=", "id=a%00", "id=a&id=", `id=${"a".repeat(201)}`]) {
    expect(await statusOf(`products?${query}`), query).toBe(400);
  }
  expect(findCollections).not.toHaveBeenCalled();
  expect(nameProducts).not.toHaveBeenCalled();
  expect(await statusOf("collections?limit=100&q=%20a%20b%20")).toBe(200);
  expect(findCollections).toHaveBeenCalledExactlyOnceWith({ text: "a b", page: 1, limit: 100 });

  const fail = () => Promise.reject(new Error("secret"));
  const headers = { authorization: `Bearer ${secretKey}` };
  const store = {
    nameProducts: fail,
    findCollections: fail,
    readDefaultLocale: async () => undefined,
    isStopped: async () => false,
  };
  const down = start({ store, listMarkets: fail });
  for (const path of ["products?id=a", "collections", "store"]) {
    const answer = await down.app.request(`/v1/${path}`, { headers });
    expect([answer.status, answer.headers.get("retry-after")], path).toEqual([503, "5"]);
    expect(await answer.text()).not.toContain("secret");
  }
  const withoutStore = start({ store });
  expect((await withoutStore.app.request("/v1/store", { headers })).status).toBe(401);
});

it("finds the market of a country, also while the database is down", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  const search = vi.fn(noProducts);
  const readMarkets = vi.fn(async () => ({ byCountry: new Map([["FR", "eu"]]), fallback: "uk" }));
  const inCountry = (server: ReturnType<typeof start>, country: string) =>
    server.app.request(
      `/v1/search?${new URLSearchParams({ key: publicKey, locale: "en", country })}`,
    );
  const server = start({ search, readMarkets });
  for (let round = 0; round < 2; round++) {
    for (const [country, market] of [
      ["fr", "eu"],
      ["US", "uk"],
    ] as const) {
      expect((await inCountry(server, country)).status).toBe(200);
      const query = expect.objectContaining({ market });
      expect(search).toHaveBeenLastCalledWith(storeId, query, expect.any(Function));
    }
    readMarkets.mockRejectedValue(new Error("no database"));
    vi.advanceTimersByTime(6000);
  }
  // A search with a market does not need the database of the markets.
  const down = start({ readMarkets });
  expect((await down.read()).status).toBe(200);
  expect((await inCountry(down, "FR")).status).toBe(503);
});

describe("the events of a shopper", () => {
  const readMarkets = async () => ({ byCountry: new Map([["GB", "uk"]]) });
  const id = "5f0b3c1e-8a52-4c3e-9d63-0c1b7a9e4d21";
  const sent = {
    consent: true,
    session: id,
    country: "gb",
    events: [{ id, type: "search", text: "secret", locale: "en", total: 1 }],
  };
  const tell = ({ app }: ReturnType<typeof start>, body: string) =>
    app.request(`/v1/events?key=${publicKey}`, { method: "POST", body });

  it("asks the browser to try again later when the database is not available", async () => {
    const saveEvents = async () => {
      throw Object.assign(new Error("secret"), { code: "57P01" });
    };
    const server = start({ readMarkets, saveEvents });
    const response = await tell(server, JSON.stringify(sent));
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(server.log.mock.calls).toEqual([["The database gave no answer: 57P01"]]);
  });

  it("has its own limits, also when it does not know the address of the shopper", async () => {
    const server = start({ readMarkets });
    const send = async (count: number) => {
      const events = Array.from({ length: count }, () => ({ ...sent.events[0], id: randomUUID() }));
      return (await tell(server, JSON.stringify({ ...sent, events }))).status;
    };
    const statuses = await Promise.all(Array.from({ length: 150 }, () => send(20)));
    // 2000 events at once, and some more for the time of the test.
    const accepted = statuses.filter((status) => status === 204).length;
    expect(accepted).toBeGreaterThanOrEqual(100);
    expect(accepted).toBeLessThan(120);
    // The requests have a limit too.
    const more = await Promise.all(Array.from({ length: 300 }, () => tell(server, "")));
    expect(more.some(({ status }) => status === 429)).toBe(true);
    const searches = await Promise.all(Array.from({ length: 150 }, () => server.read()));
    expect(new Set(searches.map(({ status }) => status))).toEqual(new Set([200]));
  });

  it("refuses the key of a store that does not exist now", async () => {
    const saveEvents = async () => {
      throw new UnknownStoreError("The store does not exist");
    };
    const response = await tell(start({ readMarkets, saveEvents }), JSON.stringify(sent));
    expect(response.status).toBe(401);
  });

  it("tells what is wrong, and does not repeat a value", async () => {
    const save = vi.fn(async () => 0);
    const server = start({ readMarkets, saveEvents: save });
    const refused = { ...sent, consent: false, session: "secret" };
    for (const [body, reason] of [
      [JSON.stringify(refused), /consent: .*session: /],
      ["secret {", /./],
      ["", /./],
    ] as const) {
      const response = await tell(server, body);
      expect(response.status, body).toBe(400);
      const { error } = (await response.json()) as { error: string };
      expect(error).toMatch(reason);
      expect(error).not.toContain("secret");
    }
    expect(save).not.toHaveBeenCalled();
    expect((await tell(server, JSON.stringify(sent))).status).toBe(204);
    expect(save).toHaveBeenCalledWith(
      expect.anything(),
      { session: id, market: "uk" },
      sent.events,
    );
  });
});

describe("the first use of a key by the shoppers", () => {
  const collection = "/v1/collections/1/products";
  const live = { live: "true" };
  const search = async () => ({ products: [], total: 1 });

  it("is one write, although the cache does not know it yet", async () => {
    const markLive = vi.fn(async () => {});
    const listCollection = search;
    const { read } = start({ markLive, search, listCollection });
    await Promise.all(Array.from({ length: 20 }, () => read(live)));
    await read(live, collection);
    expect(markLive.mock.calls).toEqual([["1"]]);
  });

  it("is not in a search that does not tell it, finds nothing, fails, or has a known key", async () => {
    const markLive = vi.fn(async () => {});
    await start({ markLive, search }).read();
    expect((await start({ markLive }).read(live)).status).toBe(200);
    const fail = async () => {
      throw new SearchEngineError("no_answer");
    };
    expect((await start({ markLive, search: fail }).read(live)).status).toBe(503);
    const findOwner = async () => ({ id: "1", type: "public", storeId, isLive: true }) as const;
    expect((await start({ markLive, search, findOwner }).read(live)).status).toBe(200);
    const { app } = start({ markLive, search });
    const headers = { authorization: `Bearer ${secretKey}` };
    const query = "market=uk&locale=en&live=true";
    expect((await app.request(`/v1/search?${query}`, { headers })).status).toBe(200);
    expect(markLive).not.toHaveBeenCalled();
  });

  it("never delays or stops the search", async () => {
    const silent = start({ search, markLive: () => new Promise(() => {}) });
    expect((await silent.read(live)).status).toBe(200);

    vi.useFakeTimers({ toFake: ["performance"] });
    const markLive = vi.fn(async () => {
      throw Object.assign(new Error("secret"), { code: "57P01" });
    });
    const { read, log } = start({ markLive, search });
    expect((await read(live)).status).toBe(200);
    await setTimeout(1);
    expect(log.mock.calls).toEqual([[expect.stringContaining("57P01")]]);
    expect((await read(live)).status).toBe(200);
    expect(markLive).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(11_000);
    expect((await read(live)).status).toBe(200);
    expect(markLive, "again after a failure").toHaveBeenCalledTimes(2);
  });
});

it("counts only the answers that a shopper gets", async () => {
  let fails = false;
  let wait = Promise.resolve();
  const answer = async () => {
    await wait;
    if (fails) throw new SearchEngineError("ConnectionError");
    return { products: [], total: 0 };
  };
  const complete = async () => (await answer()).products;
  const { app, read, usage } = start({ search: answer, listCollection: answer, complete });
  const paths = [
    ["/v1/search", "searches"],
    ["/v1/collections/a/products", "collections"],
    ["/v1/autocomplete", "suggestions"],
  ] as const;
  for (const [path, use] of paths) {
    const parameters = { q: "hat", market: "uk", locale: "en" };
    if (use === "collections") Reflect.deleteProperty(parameters, "q");
    const url = `${path}?${new URLSearchParams(parameters)}`;
    const headers = { authorization: `Bearer ${secretKey}` };
    usage.count.mockClear();
    fails = true;
    expect((await app.request(url, { headers })).status, path).toBeGreaterThanOrEqual(500);
    fails = false;
    expect((await app.request(`${url}&rules=draft`, { headers })).status, path).toBe(200);
    expect((await app.request(url, { headers, method: "HEAD" })).status, path).toBe(200);
    // The shopper continues to write, so the theme cancels the request.
    let finish = () => {};
    wait = new Promise((resolve) => {
      finish = resolve;
    });
    const canceled = new AbortController();
    const request = app.request(url, { headers, signal: canceled.signal });
    canceled.abort();
    finish();
    await request;
    expect(usage.count, path).not.toHaveBeenCalled();
    expect((await read({ ...parameters }, path)).status, path).toBe(200);
    expect(usage.count.mock.calls, path).toEqual([[storeId, use]]);
  }
});
