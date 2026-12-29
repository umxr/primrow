import { randomUUID } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { Price, Product, StoreId } from "@primrow/core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "../../../tests/acceptance/opensearch.ts";
import { GERMAN_PRODUCTS } from "../../../tests/acceptance/quality-german.ts";
import { DOCUMENT_VERSION, MAX_CHOICES, toDocument } from "./document.ts";
import type {
  CollectionQuery,
  CompletionQuery,
  Countable,
  Filter,
  FilterGroups,
  InTurn,
  ListRules,
  Range,
  SearchEngine,
  SearchQuery,
} from "./engine.ts";
import { createOpenSearchEngine } from "./opensearch.ts";
import { createSynonyms, type Synonyms } from "./synonyms.ts";
import { keysOf, splitCompound } from "./words.ts";

describe("with a false engine", () => {
  let server: Server | undefined;

  async function startEngine(answer: RequestListener, requestTimeoutMs = 2000) {
    server = createServer(answer);
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return createOpenSearchEngine({ url: `http://127.0.0.1:${port}`, requestTimeoutMs });
  }
  const engineWithResponse = (status: number, body: unknown) =>
    startEngine((_request, response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });

  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  // One index without a place makes the cluster red, and all other stores operate.
  it.each(["green", "yellow", "red"])("is ready when the cluster is %s", async (status) => {
    const engine = await engineWithResponse(200, { status, number_of_data_nodes: 1 });
    await expect(engine.ping()).resolves.toBeUndefined();
  });

  it("is not ready when no node with data is in the cluster", async () => {
    const engine = await engineWithResponse(200, { status: "red", number_of_data_nodes: 0 });
    await expect(engine.ping()).rejects.toThrow("no data node");
  });

  it("is not ready when the engine returns an error", async () => {
    const engine = await engineWithResponse(503, { error: "unavailable" });
    await expect(engine.ping()).rejects.toThrow();
  });

  it("stops each search of a crowd in time when the engine gives no answer", async () => {
    const engine = await startEngine(() => {}, 300);
    const start = performance.now();
    const query = { locale: "en", market: "uk", limit: 1 };
    const results = await Promise.allSettled(
      Array.from({ length: 300 }, () => engine.search(randomUUID() as StoreId, query)),
    );
    expect(performance.now() - start).toBeLessThan(1500);
    const errors = results.map((result) => result.status === "rejected" && result.reason.name);
    expect(new Set(errors)).toEqual(new Set(["SearchEngineError"]));
  });

  it("gives the exact words and the typing errors the time of one request together", async () => {
    let requests = 0;
    const engine = await startEngine((_request, response) => {
      requests++;
      if (requests > 1) return;
      setTimeout(() => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ hits: { total: { value: 0 }, hits: [] } }));
      }, 600);
    }, 1000);
    const start = performance.now();
    const query = { text: "shrit", locale: "en", market: "uk", limit: 1 };
    const search = engine.search(randomUUID() as StoreId, query);
    await expect(search).rejects.toMatchObject({ name: "SearchEngineError" });
    // With a time for each of the two requests, the answer comes after 1.6 seconds.
    expect(performance.now() - start).toBeLessThan(1500);
    expect(requests).toBe(2);
  });

  it("asks again without the synonyms only when the refused search has one", async () => {
    let requests = 0;
    const engine = await startEngine((_request, response) => {
      requests++;
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { type: "too_many_clauses" }, status: 400 }));
    });
    const synonyms = await createSynonyms([{ from: ["sofa"], to: ["couch"] }]);
    const requestsFor = async (text: string) => {
      requests = 0;
      const query = { text, synonyms, locale: "en", market: "uk", limit: 1 };
      const search = engine.search(randomUUID() as StoreId, query);
      await expect(search).rejects.toMatchObject({ name: "SearchRefusedError" });
      return requests;
    };
    expect(await requestsFor("lamp")).toBe(1);
    expect(await requestsFor("sofa")).toBe(2);
  });

  /** Refuses the first searches with this status, as an engine does whose memory is full. */
  async function startBusyEngine(
    refusals: number,
    { status = 429, requestTimeoutMs = 2000, answerMs = 0 } = {},
  ) {
    const requests: number[] = [];
    const engine = await startEngine(async (_request, response) => {
      requests.push(performance.now());
      const isRefused = requests.length <= refusals;
      if (answerMs > 0) await sleep(answerMs);
      response.writeHead(isRefused ? status : 200, { "content-type": "application/json" });
      const error = { type: "circuit_breaking_exception" };
      const hits = { total: { value: 1 }, hits: [] };
      response.end(JSON.stringify(isRefused ? { error, status } : { hits }));
    }, requestTimeoutMs);
    const search = (inTurn?: InTurn) =>
      engine.search(randomUUID() as StoreId, { locale: "en", market: "uk", limit: 1 }, inTurn);
    return { search, requests };
  }

  it("searches again after a short wait when the engine is too busy", async () => {
    const { search, requests } = await startBusyEngine(2);
    expect(await search()).toMatchObject({ total: 1 });
    expect(requests).toHaveLength(3);
    const [first = 0, , last = 0] = requests;
    expect(last - first, "the engine needs some time").toBeGreaterThan(100);
  });

  it("stops after some searches when the engine stays too busy", async () => {
    const { search, requests } = await startBusyEngine(Number.POSITIVE_INFINITY);
    await expect(search()).rejects.toMatchObject({ code: "circuit_breaking_exception" });
    expect(requests).toHaveLength(4);
  });

  it("does not search again when the shopper has no time left", async () => {
    const { search, requests } = await startBusyEngine(Number.POSITIVE_INFINITY, {
      requestTimeoutMs: 40,
    });
    await expect(search()).rejects.toMatchObject({ name: "SearchEngineError" });
    expect(requests).toHaveLength(1);
  });

  it("gives all its searches the time of one request together", async () => {
    // The third answer is too late, so a fourth search has no time.
    const slow = { requestTimeoutMs: 1000, answerMs: 300 };
    const { search, requests } = await startBusyEngine(Number.POSITIVE_INFINITY, slow);
    await expect(search()).rejects.toMatchObject({ name: "SearchEngineError" });
    expect(requests.length).toBeLessThan(4);
  });

  it("keeps its turn while it waits for a busy engine", async () => {
    const { search, requests } = await startBusyEngine(2);
    let turns = 0;
    await search((start) => {
      turns++;
      return start();
    });
    expect(requests).toHaveLength(3);
    expect(turns).toBe(1);
  });

  it("does not search again after a different error", async () => {
    const { search, requests } = await startBusyEngine(1, { status: 503 });
    await expect(search()).rejects.toMatchObject({ name: "SearchEngineError" });
    expect(requests).toHaveLength(1);
  });

  /** The engine refuses some searches. The others count 2 exact words or 3 similar ones. */
  async function startRefusingEngine(isRefused: (body: string, isCount: boolean) => boolean) {
    const engine = await startEngine(async (request, response) => {
      const body = Buffer.concat(await request.toArray()).toString();
      const isCount = body.includes('"track_total_hits":false');
      const isPartial = body.includes('"minimum_should_match":2');
      const hits = isCount
        ? { hits: [{ _id: "1", _score: body.includes("fuzziness") ? 3 : 2 }] }
        : { total: { value: isPartial ? 7 : 0 }, hits: [] };
      const refusal = { error: { type: "too_many_clauses" }, status: 400 };
      const status = isRefused(body, isCount) ? 400 : 200;
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(status === 400 ? refusal : { hits }));
    });
    return (text: string, synonyms?: Synonyms) => {
      const query = { text, synonyms, locale: "en", market: "uk", limit: 1 };
      return engine.search(randomUUID() as StoreId, query);
    };
  }

  it.each([
    ["list", false],
    ["count", true],
  ])(
    "gives the products with the exact words when it cannot %s the similar ones",
    async (_, no) => {
      const search = await startRefusingEngine(
        (body, isCount) => body.includes("fuzziness") && isCount === no,
      );
      for (const text of ["blue cotton shrit xyzzy", "cotton shrit xyzzy"]) {
        expect(await search(text), text).toMatchObject({ total: 7, partial: true });
      }
    },
  );

  it("leaves out the synonyms before the similar words", async () => {
    const bodies: string[] = [];
    const search = await startRefusingEngine((body) => {
      bodies.push(body);
      return body.includes("fuzziness") && body.includes("couch");
    });
    const synonyms = await createSynonyms([{ from: ["sofa"], to: ["couch"] }]);
    await search("blue cotton shrit sofa", synonyms);
    const similar = bodies.filter((body) => body.includes("fuzziness"));
    expect(similar.some((body) => !body.includes("couch"))).toBe(true);
  });

  it("starts each of its searches in a turn, and fails when one of them gets no turn", async () => {
    let requests = 0;
    const engine = await startEngine((_request, response) => {
      requests++;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ hits: { total: { value: 0 }, hits: [] } }));
    });
    const query: SearchQuery = {
      ...{ text: "shrit", locale: "en", market: "uk", limit: 1 },
      filters: [{ by: "option", name: "Color", values: ["Red"] }],
      counts: [{ by: "option", name: "Color" }, { by: "vendor" }],
    };
    let turns = 0;
    const search = (last = Number.POSITIVE_INFINITY) =>
      engine.search(randomUUID() as StoreId, query, (start) =>
        ++turns > last ? Promise.reject(new Error("no turn")) : start(),
      );
    await search();
    // The products, two counts and the texts of the option. Then the search without the filter.
    expect(turns).toBeGreaterThan(4);
    expect(requests).toBe(turns);
    for (let last = turns - 1; last >= 0; last--) {
      turns = 0;
      await expect(search(last), `${last} turns`).rejects.toThrow("no turn");
    }
    const rules = { pin: [], hide: [], bury: [], boost: [{ by: "id" as const, values: ["1"] }] };
    const mark = engine.markRules(randomUUID() as StoreId, { ids: ["1"], rules }, () =>
      Promise.reject(new Error("no turn")),
    );
    await expect(mark).rejects.toThrow("no turn");
  });

  it("does not wait for the texts that a different shopper asks for", async () => {
    const engine = await engineWithResponse(200, { hits: { total: { value: 0 }, hits: [] } });
    const query: SearchQuery = {
      ...{ locale: "fr", market: "uk", limit: 1 },
      counts: [{ by: "productType" }],
    };
    const store = randomUUID() as StoreId;
    let waiting = 0;
    void engine.search(store, query, () => new Promise(() => waiting++));
    expect(waiting, "this shopper gets no turn").toBe(3);
    expect(await engine.search(store, query)).toMatchObject({ counts: [{ values: [] }] });
  });
});

describe("with the real engine", () => {
  let openSearch: TestEngine;
  let engine: SearchEngine;

  beforeAll(async () => {
    openSearch = await startOpenSearch();
    engine = createOpenSearchEngine({ url: openSearch.url, requestTimeoutMs: 10_000 });
  }, 300_000);
  afterAll(async () => {
    await engine?.close();
    await openSearch?.stop();
  });

  const product = (id: string, prices: Record<string, Price>, changes: Partial<Product> = {}) => ({
    id,
    title: { en: "Hat", fr: "Chapeau" },
    description: { en: "" },
    tags: [],
    images: [],
    publishedIn: ["uk", "eu"],
    variants: [{ id: "v", available: true, options: [], prices }],
    metafields: {},
    ...changes,
  });

  /** Each collection has the ranks of its products. */
  async function newStore(
    products: Product[],
    collections: Record<string, Record<string, number>> = {},
    defaultLocale = "en",
  ) {
    const id = randomUUID() as StoreId;
    const index = await engine.createIndex(id, defaultLocale);
    const collectionsOf = (productId: string) =>
      Object.entries(collections).flatMap(([id, ranks]) => {
        const rank = ranks[productId];
        return rank === undefined ? [] : [{ id, rank }];
      });
    const writes = products.map((each) => ({
      id: each.id,
      revision: 1,
      document: toDocument(each, defaultLocale, collectionsOf(each.id)),
    }));
    expect(await engine.write(index, writes)).toEqual([]);
    await engine.makeLive(id, index);
    const search = (query: Partial<SearchQuery> = {}) =>
      engine.search(id, { text: "hat", locale: "en", market: "uk", limit: 10, ...query });
    const listCollection = (query: Partial<CollectionQuery> = {}) =>
      engine.listCollection(id, {
        collection: "1",
        locale: "en",
        market: "uk",
        limit: 10,
        ...query,
      });
    /** Gives the IDs of the products with all words. The best product is first. */
    const find = async (text: string, locale = "en", more: Partial<SearchQuery> = {}) => {
      const { products, partial } = await search({ text, locale, ...more });
      return partial ? [] : products.map(({ id }) => id);
    };
    const complete = async (text: string, more: Partial<CompletionQuery> = {}) =>
      (await engine.complete(id, { text, locale: "en", market: "uk", limit: 10, ...more })).map(
        ({ id }) => id,
      );
    const mark = async (rules: ListRules, ids: string[]) =>
      Object.fromEntries(await engine.markRules(id, { ids, rules }));
    return { id, index, search, find, complete, listCollection, mark };
  }
  /** The ID is the title. */
  const named = (title: string, changes: Partial<Product> = {}) =>
    product(title, {}, { title: { en: title }, ...changes });
  const pounds = (amount: string) => ({ uk: { amount, currency: "GBP" } });

  it("gives products with the same price one order, and those without a price at the end", async () => {
    const { search } = await newStore([
      product("free", { eu: { amount: "1", currency: "EUR" } }),
      product("none", {}, { variants: [] }),
      ...["e", "b", "d", "a", "c"].map((id) => product(id, pounds("5.00"))),
      product("cheap", { ...pounds("4.99"), eu: { amount: "99", currency: "EUR" } }),
      product("dear", pounds("10.00")),
    ]);
    const read = async (sort: SearchQuery["sort"] & {}) => {
      const ids: string[] = [];
      for (let page = 1; page <= 4; page++) {
        const { products, total } = await search({ sort, page, limit: 3 });
        expect(total).toBe(9);
        ids.push(...products.map(({ id }) => id));
      }
      return ids;
    };
    const same = ["a", "b", "c", "d", "e"];
    expect(await read("price_asc")).toEqual(["cheap", ...same, "dear", "free", "none"]);
    expect(await read("price_desc")).toEqual(["dear", ...same, "cheap", "free", "none"]);
    expect((await read("relevance")).toSorted()).toEqual(
      [...same, "cheap", "dear", "free", "none"].toSorted(),
    );
  });

  it("tells the options and the metafields of the products, also with strange names", async () => {
    const option = (name: string, value: string) => ({ name: { en: name }, value: { en: value } });
    const variant = (id: string, ...options: ReturnType<typeof option>[]) => ({
      ...{ id, available: true, options, prices: {} },
    });
    const strange = ["a=b", "a.*", "a", "Größe", "x|y", "__proto__", "1\n2", "%2A"];
    const { id } = await newStore([
      // More values than one search of the engine gives.
      ...Array.from({ length: 3 }, (_, part) =>
        product(
          `many ${part}`,
          {},
          {
            variants: Array.from({ length: 1000 }, (_, index) =>
              variant(`${index}`, option("Many", `${part} ${index}`)),
            ),
          },
        ),
      ),
      product(
        "strange",
        {},
        {
          variants: [variant("v", ...strange.map((name) => option(name, "x=y")))],
          metafields: {
            "custom.a.b*c": { type: "string", value: "x" },
            "custom.width": { type: "number", value: 5 },
            "custom.empty": { type: "string", value: [] },
          },
        },
      ),
    ]);
    let turns = 0;
    const inTurn: InTurn = (search) => {
      turns++;
      return search();
    };
    const { filters, partial } = await engine.listFilters(id, inTurn);
    // Two or more for the options, and one for the metafields.
    expect(turns).toBeGreaterThanOrEqual(3);
    expect(partial).toBeUndefined();
    const namesOf = (by: string) =>
      filters.flatMap((one) => (one.by === by && "name" in one ? [one.name] : []));
    expect(namesOf("option").toSorted()).toEqual([...strange, "Many"].toSorted());
    expect(namesOf("metafield")).toContain("custom.a.b*c");
    expect(namesOf("number")).toEqual(["custom.width"]);
    const { id: empty } = await newStore([]);
    expect(await engine.listFilters(empty)).toEqual({ filters: [] });
    const missing = engine.listFilters(randomUUID() as StoreId);
    await expect(missing).rejects.toThrow("index_not_found_exception");
  });

  it("tells the options after one with many values, and when it does not tell all", async () => {
    const LENGTH = 1000;
    /** Each product has 1,000 values of one option. */
    const storeWith = (...names: string[]) =>
      newStore(
        names.map((name, part) =>
          product(
            `${part}`,
            {},
            {
              variants: Array.from({ length: LENGTH }, (_, index) => ({
                ...{ id: `${index}`, available: true, prices: {} },
                options: [{ name: { en: name }, value: { en: `${part} ${index}` } }],
              })),
            },
          ),
        ),
      );
    const [large, many] = await Promise.all([
      storeWith(...Array<string>(21).fill("Color"), "Size"),
      storeWith(...Array.from({ length: 21 }, (_, index) => `Option ${index + 10}`)),
    ]);
    const toOptions = (...names: string[]) => names.map((name) => ({ by: "option", name }));
    expect(await engine.listFilters(large.id)).toEqual({ filters: toOptions("Color", "Size") });
    const { filters, partial } = await engine.listFilters(many.id);
    expect(partial).toBe(true);
    expect(filters).toHaveLength(20);
  });

  it("gives the products of one collection in its own order or by price", async () => {
    const special = "gid://a/Collection/1*?";
    const { listCollection } = await newStore(
      [
        product("a", pounds("5.00")),
        product("b", { ...pounds("5.00"), eu: { amount: "1", currency: "EUR" } }),
        product("c", pounds("20.00")),
        product("d", {}),
        product("e", pounds("3.00")),
        product("hidden", pounds("1.00"), { publishedIn: ["eu"] }),
        product("other", pounds("1.00")),
      ],
      {
        // The next two ranks need all bits of the largest position.
        1: { d: -(2 ** 52), b: 2 ** 52 - 1, a: 2 ** 52, e: 0, c: -1, hidden: 5 },
        2: { a: 1, b: 2, c: 3, d: 4, e: 5, other: 0 },
        [special]: { c: 1, a: 2 },
      },
    );
    const read = async (query: Partial<CollectionQuery> = {}) => {
      const ids: string[] = [];
      for (let page = 1; page <= 3; page++) {
        const { products, total } = await listCollection({ page, limit: 2, ...query });
        expect(total).toBe(query.collection ? 2 : 5);
        ids.push(...products.map(({ id }) => id));
      }
      return ids;
    };
    expect(await read()).toEqual(["d", "c", "e", "b", "a"]);
    expect(await read({ sort: "price_asc" })).toEqual(["e", "a", "b", "c", "d"]);
    expect(await read({ sort: "price_desc" })).toEqual(["c", "a", "b", "e", "d"]);
    expect(await read({ collection: special })).toEqual(["c", "a"]);
    expect((await listCollection({ market: "eu" })).total).toBe(6);
    for (const collection of ["3", "*", "gid://a/Collection/1"]) {
      expect(await listCollection({ collection }), collection).toEqual({ products: [], total: 0 });
    }
  });

  const rulesWith = (rules: Partial<ListRules>): ListRules => ({
    ...{ hide: [], pin: [], bury: [], boost: [] },
    ...rules,
  });

  it("keeps the order of almost equal products in each level of the rules", async () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const vocabulary = "linen shirt cotton red wool coat scarf long short soft warm silk".split(
      " ",
    );
    const text = (length: number) =>
      Array.from({ length }, () => vocabulary[random(vocabulary.length)]).join(" ");
    const products = Array.from({ length: 1500 }, (_, index) =>
      product(
        `${index}`,
        {},
        {
          title: { en: text(1 + random(9)) },
          description: { en: text(random(120)) },
          vendor: `${random(4)}`,
        },
      ),
    );
    const { find } = await newStore(products);
    const vendorOf = new Map(products.map(({ id, vendor }) => [id, vendor]));
    const byVendor = (value: string) => [{ by: "vendor" as const, values: [value] }];
    for (const words of ["shirt", "linen shirt", "the red wool coat", "shrit", "the linne shirt"]) {
      const usual = await find(words, "en", { limit: 2000 });
      const pin = [usual.at(-1), usual[10], usual[0]] as string[];
      const rest = (vendor: string) =>
        usual.filter((id) => vendorOf.get(id) === vendor && !pin.includes(id));
      const normal = usual.filter(
        (id) => ["2", "3"].includes(vendorOf.get(id) as string) && !pin.includes(id),
      );
      const rules = rulesWith({ pin, boost: byVendor("0"), bury: byVendor("1") });
      const found = await find(words, "en", { limit: 2000, rules });
      expect(usual.length).toBeGreaterThan(200);
      expect(found, words).toEqual([...pin, ...rest("0"), ...normal, ...rest("1")]);
    }
  });

  it("does not look for typing errors when the merchant hides the only product", async () => {
    const { find, complete } = await newStore([named("Belt"), named("Bell"), named("Hat")]);
    const hide = rulesWith({ hide: [{ by: "id", values: ["Belt"] }] });
    expect(await find("belt", "en", { rules: hide })).toEqual([]);
    expect(await complete("belt", { rules: hide })).toEqual([]);
    const pin = rulesWith({ pin: ["Hat"] });
    expect(await find("belt", "en", { rules: pin })).toEqual(["Hat", "Belt"]);
    expect(await complete("bel", { rules: pin })).toEqual(["Hat", "Bell", "Belt"]);
    expect((await find("bekt", "en", { rules: pin })).slice(0, 2)).toEqual(["Hat", "Belt"]);
  });

  it("tells the action of each product, and the same one that the list used", async () => {
    const ids = ["Belt", "Bell", "Hat", "Coat"];
    const { mark } = await newStore(ids.map((id) => named(id)));
    const byId = (...values: string[]) => [{ by: "id" as const, values }];
    const boost = byId("Belt", "Bell", "Hat");
    const rules = rulesWith({ pin: ["Belt", "Missing"], bury: byId("Belt", "Bell"), boost });
    expect(await mark(rules, ids)).toEqual({ Belt: "pin", Bell: "bury", Hat: "boost" });
    expect(await mark(rules, ["Hat"]), "only the products of the page").toEqual({ Hat: "boost" });
    expect(await mark(rules, [])).toEqual({});
    expect(await mark(rulesWith({}), ids)).toEqual({});
    expect(await mark(rulesWith({ bury: byId("Coat") }), ids)).toEqual({ Coat: "bury" });

    const page = Array.from({ length: 100 }, (_, index) => `Product ${index}`);
    const large = await newStore(page.map((id) => named(id)));
    const marks = await large.mark(rulesWith({ boost: byId(...page) }), page);
    expect(Object.keys(marks)).toHaveLength(100);
  });

  it("accepts the largest rules together with a long text", async () => {
    const { find, mark } = await newStore([named("Hat"), named("Coat")]);
    const many = (length: number) => Array.from({ length }, (_, index) => `Product ${index}`);
    // 5 rules can have 250 parts together, and each metafield is a different field of the engine.
    const targets = many(84).map((name) => ({ by: "metafield" as const, name, values: many(10) }));
    const pin = [...many(249), "Coat"];
    const rules = rulesWith({ pin, hide: targets, boost: targets, bury: targets });
    const longWords = Array.from({ length: 18 }, (_, index) => `jackett${index % 10}xy`);
    for (const text of [
      "hat",
      "a b c d e f ".repeat(16).trim(),
      longWords.join(" "),
      "jacket ".repeat(28),
      "lederjacke ".repeat(18),
    ]) {
      for (const locale of ["en", "de"])
        expect(await find(text, locale, { rules }), `${text} ${locale}`).toEqual(
          text === "hat" ? ["Coat", "Hat"] : ["Coat"],
        );
    }
    const page = [...many(99), "Hat"];
    expect(await mark(rulesWith({ boost: targets, bury: targets }), page)).toEqual({});
    // Without a product, the engine also looks for typing errors.
    const missing = rulesWith({ ...rules, pin: many(250) });
    for (const locale of ["en", "fr", "de"]) {
      expect(await find("jackett trouserr sweaterr", locale, { rules: missing })).toEqual([]);
      expect(await find("coatt", locale, { rules: missing })).toEqual(["Coat"]);
    }
  });

  it("accepts the largest synonyms together with a long text and typing errors", async () => {
    const { find } = await newStore([named("Jacket"), named("Parka"), named("Hat")]);
    const letters = "abcdefghij".split("");
    const other = letters.map((letter) => `ultra-warm winter ${letter}`);
    const synonyms = await createSynonyms([
      { from: ["jacket", "coat", "anorak"], to: ["parka", ...other.slice(1)] },
    ]);
    const many = Array.from({ length: 250 }, (_, index) => `Product ${index}`);
    const targets = many.map((name) => ({ by: "metafield" as const, name, values: many }));
    const rules = rulesWith({ pin: many, boost: targets });
    for (const locale of ["en", "fr", "de"]) {
      const more = { synonyms, rules };
      expect(await find("jacket", locale, more)).toEqual(["Jacket", "Parka"]);
      expect(await find("coat", locale, more)).toEqual(["Parka"]);
      expect(await find("jackte", locale, more)).toEqual(["Jacket"]);
      expect(await find("jacket coat anorak", locale, more)).toEqual(["Parka"]);
      expect(await find("jacket coatt trouserr sweaterr", locale, more)).toEqual([]);
      expect(await find("jacket coat ".repeat(16), locale, more)).toEqual(["Parka"]);
    }
  });

  it.each([
    ["a hyphen", (index: number) => `ab${index}-shirt`],
    // The engine makes two words of each of these.
    ["a dot", (index: number) => `no.${index}`],
    ["a colon", (index: number) => `${index}:9`],
  ])("accepts the largest synonyms with %s together with the largest rules", async (_, toWord) => {
    const own = ["sofa", "lamp", "chair", "rug"];
    const words = [...own, "red", "blue", "green", "black", "white", "long"];
    const others = Array.from({ length: 40 }, (_, index) => toWord(index));
    const letter = (index: number) => String.fromCharCode(97 + (index % 26));
    // The engine counts only the similar words that a product has.
    const similar = Array.from(
      { length: 230 },
      (_, index) => `velvet${letter(index)}n${letter(index / 26)}`,
    );
    // The engine counts only the fields that have a word, so these products have it in all fields.
    const everywhere = (text: string) =>
      product(
        text,
        {},
        {
          title: { en: text, fr: text },
          description: { en: text, fr: text },
          tags: text.split(" "),
          variants: [{ id: "v", sku: text, available: true, options: [], prices: {} }],
        },
      );
    const { find, complete } = await newStore([
      everywhere(words.join(" ")),
      everywhere(others.join(" ")),
      ...similar.map((word) => everywhere(`${own.join(" ")} ${word}`)),
    ]);
    const synonyms = await createSynonyms(
      own.map((word, index) => ({
        from: [word],
        to: others.slice(index * 10, index * 10 + 10),
      })),
    );
    const many = Array.from({ length: 250 }, (_, index) => `Product ${index}`);
    const hide = many.map((name) => ({ by: "option" as const, name, values: ["a"] }));
    const rules = rulesWith({ pin: many, hide });
    for (const locale of ["en", "fr"]) {
      for (const length of [4, 6, 7, 8, 10]) {
        const text = words.slice(0, length).join(" ");
        const more = { synonyms, rules, limit: 300 };
        const products = length === 4 ? 232 : 1;
        expect(await find(text, locale, more), `${length} ${locale}`).toHaveLength(products);
        expect(await complete(text, { ...more, locale })).toHaveLength(products);
      }
      const mistake = `${own.join(" ")} velvteana`;
      const usual = await find(mistake, locale);
      expect(usual.length).toBeGreaterThan(0);
      expect(await find(mistake, locale, { synonyms }), locale).toEqual(usual);
    }
  });

  it("searches without the synonyms when they are too large for the engine", async () => {
    const { find } = await newStore([named("Sofa"), named("Couch"), named("Velvet sofa")]);
    // These do not come from `createSynonyms`, which has a limit.
    const isLast = false;
    const large = Array.from({ length: 1100 }, (_, index) => [{ word: `couch${index}`, isLast }]);
    const synonyms: Synonyms = {
      split: (words) => words.map((word) => ({ words: [word], synonyms: large })),
    };
    expect(await find("sofa", "en", { synonyms })).toEqual(await find("sofa"));
    expect(await find("velvte sofa", "en", { synonyms })).toEqual(["Velvet sofa"]);
  });

  it("needs all words of a synonym, in each place of a product", async () => {
    const { find } = await newStore([
      named("Trainer"),
      named("Running shoe"),
      named("Running shirt"),
      named("Leather shoe"),
      product("Described", {}, { description: { en: "A trainer" } }),
      product("Divided", {}, { title: { en: "Shoe" }, description: { en: "For running" } }),
    ]);
    const synonyms = await createSynonyms([
      { from: ["trainer", "runner"], to: ["trainer", "running shoe"] },
    ]);
    expect(await find("trainer", "en", { synonyms })).toEqual([
      "Trainer",
      "Running shoe",
      ...["Divided", "Described"],
    ]);
    // An error in one word finds the synonyms of the other ones, and exact words stay first.
    expect(await find("trainr", "en", { synonyms })).toEqual(["Trainer", "Described"]);
  });

  it("does not mix the options or the values of different rules", async () => {
    const withOption = (id: string, name: string, value: string, available = true) =>
      product(
        id,
        {},
        {
          variants: [
            { id, available, options: [{ name: { en: name }, value: { en: value } }], prices: {} },
          ],
        },
      );
    const { search } = await newStore([
      withOption("red", "Color", "Red"),
      withOption("small", "Size", "Small"),
      withOption("size red", "Size", "Red"),
      withOption("sold", "Color", "Small", false),
    ]);
    const shown = async (hide: ListRules["hide"]) =>
      (await search({ rules: rulesWith({ hide }) })).products.map(({ id }) => id).toSorted();
    const color = { by: "option" as const, name: "Color", values: ["Red"] };
    const size = { by: "option" as const, name: "Size", values: ["Small"] };
    expect(await shown([color, size])).toEqual(["size red", "sold"]);
    expect(await shown([color, { by: "available", value: false }])).toEqual(["size red", "small"]);
    const both = [true, false].map((value) => ({ by: "available" as const, value }));
    expect(await shown(both)).toEqual([]);
  });

  it("sorts by price when no product has a price in the market", async () => {
    const { search } = await newStore([named("b"), named("a")]);
    const { products } = await search({ text: undefined, sort: "price_desc" });
    expect(products.map(({ id }) => id)).toEqual(["a", "b"]);
  });

  // The computers of GitHub need about 20 seconds for the 300 rounds.
  it("finds the same products and counts as a simple calculation for each group of filters", {
    timeout: 60_000,
  }, async () => {
    // The same numbers in each run.
    let seed = 1;
    const random = (count: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >>> 16) % count;
    };
    const pick = <T>(values: readonly T[]) => values[random(values.length)] as T;
    // In a field name, a dot makes a field in a field, and a star means all fields.
    const markets = ["m.1", "m.2", "m*", "gid://shop/Market/1"];
    const colors = ["Red", "Blue", "red", "Red=M"];
    const sizes = ["S", "M", "L"];
    const products = Array.from({ length: 250 }, (_, index) => {
      const variants: Product["variants"] = Array.from({ length: random(6) }, (_, variant) => ({
        id: `${variant}`,
        available: random(3) > 0,
        options: [
          { name: { en: "Color", fr: "Couleur" }, value: { en: pick(colors), fr: "X" } },
          ...(random(5) ? [{ name: { en: "Size" }, value: { en: pick(sizes) } }] : []),
        ],
        prices: Object.fromEntries(
          markets
            .filter(() => random(4))
            .map((market) => [market, { amount: `${random(10)}.${random(10)}0`, currency: "EUR" }]),
        ),
      }));
      // Some products have too many option values for `choices`.
      for (let code = 0; index % 10 === 0 && code <= MAX_CHOICES; code++) {
        const prices = Object.fromEntries(
          markets.map((market) => [market, { amount: "5.00", currency: "EUR" }]),
        );
        const options = [{ name: { en: "Code" }, value: { en: `${code}` } }];
        variants.push({ id: `code ${code}`, available: false, options, prices });
      }
      return product(
        String(index).padStart(3, "0"),
        {},
        {
          variants,
          publishedIn: markets,
          vendor: pick(["A", "B", "C"]),
          tags: ["x", "y", "z"].filter(() => random(2)),
          metafields: {
            // The dot must not put one field into the other one.
            w: { type: "number", value: 100 },
            "w.min": { type: "number", value: [random(9), random(9)] },
          },
        },
      );
    });
    const { search } = await newStore(products);

    const range = () => {
      const [min, max] = [random(10), random(10)].toSorted((a, b) => a - b) as [number, number];
      return pick([{ min }, { max }, { min, max }]);
    };
    const makers: (() => Filter)[] = [
      () => ({ by: "option", name: "Color", values: [pick([...colors, "Cold"]), pick(colors)] }),
      () => ({ by: "option", name: "Size", values: [pick(sizes)] }),
      () => ({ by: "price", ...range() }),
      () => ({ by: "available" }),
      () => ({ by: "vendor", values: [pick(["A", "AB", "C"])] }),
      () => ({ by: "tag", values: [pick(["x", "y", "xy"]), "z"] }),
      () => ({ by: "number", name: "w.min", ...range() }),
    ];
    const allGroups: FilterGroups[] = [
      {
        filter: { by: "option", name: "Color" },
        groups: [
          // A variant has only one of them, but a product can have both. One value is in two groups.
          { value: "Cold", values: ["Blue", "Red=M"], labels: { en: "Cool", fr: "Froid" } },
          // The name of a group can also be a value, and a value of a different group.
          { value: "Red", values: ["red", "Red=M"] },
        ],
      },
      {
        filter: { by: "tag" },
        // One search of the engine cannot count so many groups.
        groups: [
          ...Array.from({ length: 45 }, (_, index) => ({ value: `none ${index}`, values: ["-"] })),
          { value: "xy", values: ["x", "y"] },
        ],
      },
      {
        filter: { by: "vendor" },
        groups: [
          { value: "AB", values: ["A", "B", "A"] },
          { value: "C", values: ["C", "A"] },
        ],
      },
    ];
    /** What the values of a filter mean in one round. */
    let groups: FilterGroups[] = [];
    const groupsOf = (one: Countable | Filter) =>
      groups.find(({ filter }) => nameOf(filter) === nameOf(one))?.groups ?? [];
    const includes = (filter: Filter & { values: string[] }, value: string) =>
      filter.values.some((each) => {
        const group = groupsOf(filter).find(({ value }) => value === each);
        return each === value || group?.values.includes(value);
      });
    const isIn = (value: number, { min = 0, max = 99 }: Range) => value >= min && value <= max;
    type Shown = (typeof products)[number];
    const matches = (
      filter: Filter,
      market: string,
      shown: Shown,
      variant?: Product["variants"][0],
    ) => {
      switch (filter.by) {
        case "vendor":
          return includes(filter, shown.vendor ?? "");
        case "tag":
          return shown.tags.some((tag) => includes(filter, tag));
        case "number": {
          const { value } = shown.metafields[filter.name] as { value: number[] };
          return value.some((each) => isIn(each, filter));
        }
        case "option":
          return variant?.options.some(
            ({ name, value }) => name.en === filter.name && includes(filter, value.en ?? ""),
          );
        case "available":
          return variant?.available;
        case "price": {
          const price = variant?.prices[market];
          return price && isIn(Number(price.amount), filter);
        }
        default:
          throw new Error(`No product has ${filter.by}`);
      }
    };

    const findAll = (filters: Filter[], market: string) => {
      const variantFilters = filters.filter(({ by }) =>
        ["option", "price", "available"].includes(by),
      );
      const others = filters.filter((filter) => !variantFilters.includes(filter));
      return products.flatMap((shown) => {
        if (!others.every((filter) => matches(filter, market, shown))) return [];
        const variants = shown.variants.filter((variant) =>
          variantFilters.every((filter) => matches(filter, market, shown, variant)),
        );
        return variantFilters.length === 0 || variants.length > 0 ? [{ shown, variants }] : [];
      });
    };

    const values = {
      "option Color": colors,
      "option Size": sizes,
      vendor: ["A", "B", "C"],
      tag: ["x", "y", "z"],
      available: ["true"],
    };
    const counts: Countable[] = [
      { by: "option", name: "Color" },
      { by: "option", name: "Size" },
      { by: "vendor" },
      { by: "tag" },
      { by: "available" },
      { by: "price" },
      { by: "number", name: "w.min" },
    ];
    const nameOf = (one: Countable | Filter) => ("name" in one ? `${one.by} ${one.name}` : one.by);
    function countAll(one: Countable, filters: Filter[], market: string) {
      const own = filters.find((filter) => nameOf(filter) === nameOf(one));
      const others = filters.filter((filter) => filter !== own);
      if (one.by === "price" || one.by === "number") {
        const numbers = findAll(others, market).flatMap(({ shown, variants }) =>
          one.by === "price"
            ? variants.flatMap(({ prices: { [market]: price } }) =>
                price ? [Number(price.amount)] : [],
              )
            : (shown.metafields["w.min"] as { value: number[] }).value,
        );
        const range = { min: Math.min(...numbers), max: Math.max(...numbers) };
        return numbers.length > 0 ? { range } : {};
      }
      const selected: readonly string[] = own && "values" in own ? own.values : own ? ["true"] : [];
      const grouped = groupsOf(one).flatMap(({ values }) => values);
      const names = groupsOf(one).map(({ value }) => value);
      const all = [...names, ...selected, ...values[nameOf(one) as keyof typeof values]];
      const list = [...new Set(all)]
        .filter((value) => {
          return names.includes(value) || !grouped.includes(value) || selected.includes(value);
        })
        .map((value) => {
          const filter = one.by === "available" ? one : { ...one, values: [value] };
          const count = findAll([...others, filter as Filter], market).length;
          const label = groupsOf(one).find((group) => group.value === value)?.labels?.en ?? value;
          return { value, label, count };
        })
        .filter(({ value, count }) => count > 0 || selected.includes(value))
        .toSorted((a, b) => b.count - a.count || (a.value < b.value ? -1 : 1));
      return { ...(one.by === "option" && { label: one.name }), values: list };
    }

    let found = 0;
    for (let round = 0; round < 300; round++) {
      const market = pick(markets);
      const filters = makers.filter(() => random(5) < 2).map((make) => make());
      groups = allGroups.filter(() => random(2));
      const context = JSON.stringify({
        market,
        filters,
        groups: groups.map(({ filter }) => filter),
      });
      const query = { text: undefined, market, limit: 250, filters, counts, groups };
      const result = await search(query);
      const ids = result.products.map(({ id }) => id).toSorted();
      expect(ids, context).toEqual(findAll(filters, market).map(({ shown }) => shown.id));
      for (const [index, one] of counts.entries()) {
        const expected = countAll(one, filters, market);
        const counted = result.counts?.[index];
        // The order of selected values without products does not matter.
        const sorted = counted?.values?.toSorted(
          (a, b) => b.count - a.count || (a.value < b.value ? -1 : 1),
        );
        const sortedCount = { ...counted, ...(sorted && { values: sorted }) };
        expect(sortedCount, `${nameOf(one)} ${context}`).toEqual(expected);
      }
      if (filters.length > 0) found += ids.length;
    }
    expect(found, "the filters find products").toBeGreaterThan(1000);
  });

  it("accepts the largest product of a shop, in many markets and collections", async () => {
    const markets = Array.from({ length: 50 }, (_, index) => `gid://shop/Market/${index}`);
    const prices = Object.fromEntries(
      markets.map((market) => [market, { amount: "10.00", currency: "EUR" }]),
    );
    const variants = Array.from({ length: 2048 }, (_, index) => ({
      id: `${index}`,
      available: true,
      options: ["Size", "Length", "Width"].map((name) => ({
        name: { en: name },
        value: { en: `${index}` },
      })),
      prices,
    }));
    const collections = Object.fromEntries(
      Array.from({ length: 9900 }, (_, index) => [`${index}`, { large: 1 }]),
    );
    const large = product("large", {}, { variants, publishedIn: markets });
    const { search } = await newStore([large], collections);
    const filters: Filter[] = [
      { by: "option", name: "Size", values: ["2047"] },
      { by: "price", max: 10 },
    ];
    expect((await search({ market: "gid://shop/Market/49", filters })).total).toBe(1);
  });

  it("counts a selected value also when the option has too many values", async () => {
    const products = Array.from({ length: 6 }, (_, index) => {
      const variants = Array.from({ length: 2000 }, (_, variant) => ({
        id: `${variant}`,
        available: true,
        options: [{ name: { en: "Serial" }, value: { en: `${10_000 + index * 2000 + variant}` } }],
        prices: {},
      }));
      return product(`${index}`, {}, { variants });
    });
    const { search } = await newStore(products);
    const one = { by: "option", name: "Serial" } as const;
    const filters: Filter[] = [{ ...one, values: ["10000", "21999"] }];
    const { total, counts } = await search({ filters, counts: [one] });
    expect(total).toBe(2);
    expect(counts?.[0]?.values).toHaveLength(101);
    for (const value of ["10000", "21999"]) {
      expect(counts?.[0]?.values).toContainEqual({ value, label: value, count: 1 });
    }
  });

  it("gives the card in the language and the market of the shopper", async () => {
    const alt = { en: "Front", fr: "Devant" };
    const { search } = await newStore([
      product(
        "1",
        { ...pounds("10.10"), eu: { amount: "12", currency: "EUR", compareAt: "15" } },
        {
          handle: { en: "hat", fr: "chapeau" },
          vendor: "Example",
          images: [{ url: "/1.jpg", alt }, { url: "/2.jpg" }],
        },
      ),
      product("2", {}, { title: { en: "Bare hat" }, images: [{ url: "/3.jpg" }], variants: [] }),
    ]);
    expect(await search({ text: "chapeau", locale: "fr", market: "eu" })).toEqual({
      products: [
        {
          id: "1",
          handle: "chapeau",
          title: "Chapeau",
          vendor: "Example",
          image: { url: "/1.jpg", alt: "Devant" },
          available: true,
          price: { min: "12", max: "12", currency: "EUR", compareAt: "15" },
        },
      ],
      total: 1,
    });
    // "constructor" is a name that each JavaScript object has.
    for (const locale of ["de", "constructor", "*"]) {
      expect((await search({ text: "bare", locale })).products, locale).toEqual([
        { id: "2", title: "Bare hat", image: { url: "/3.jpg" }, available: false },
      ]);
    }
  });

  it("finds all products of the market without a text", async () => {
    const { search } = await newStore([
      product("1", {}),
      product("2", {}, { title: { en: "Scarf" } }),
      product("3", {}, { publishedIn: ["eu"] }),
    ]);
    const { products, total } = await search({ text: undefined });
    expect([products.map(({ id }) => id), total]).toEqual([["1", "2"], 2]);
  });

  it("tells a search that always fails from a search that can operate later", async () => {
    const { search } = await newStore([product("1", {})]);
    const text = Array.from({ length: 1500 }, (_, i) => `w${i}`).join(" ");
    await expect(search({ text })).rejects.toMatchObject({ name: "SearchRefusedError" });

    const missing = engine.search(randomUUID() as StoreId, {
      locale: "en",
      market: "uk",
      limit: 1,
    });
    await expect(missing).rejects.toMatchObject({
      name: "SearchEngineError",
      code: "index_not_found_exception",
    });
  });

  // The index of an older server can miss fields, and would give a part of the products.
  it("gives an error and not a part of the products until the index has the current version", async () => {
    const { id, index, search, complete, listCollection } = await newStore([product("1", {})]);
    const actions = [
      { remove: { index, alias: "*" } },
      { add: { index, alias: `primrow-${id}` } },
      { add: { index, alias: `primrow-${id}-v${DOCUMENT_VERSION - 1}` } },
    ];
    const response = await fetch(`${openSearch.url}/_aliases`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actions }),
    });
    expect(response.ok).toBe(true);
    for (const read of [search, () => search({ text: undefined }), () => complete("h")]) {
      await expect(read()).rejects.toMatchObject({ name: "SearchEngineError" });
    }
    await expect(listCollection()).rejects.toMatchObject({ name: "SearchEngineError" });

    const next = await engine.createIndex(id, "en");
    await engine.makeLive(id, next, index);
    expect(await search()).toEqual({ products: [], total: 0 });
  });

  it("puts a word in the title before the same word in a different text", async () => {
    const full = (title: string, tag = "new", description = "For the winter") =>
      named(title, { tags: [tag, "sale"], description: { en: description } });
    // The word is in almost all titles, and thus rare only in the other texts.
    const others = Array.from({ length: 30 }, (_, i) => full(`Snowboard ${i}`));
    const words = "a board with a long name for all people who like the snow and the mountains";
    const { find } = await newStore([
      full("Wax", "new", "snowboard ".repeat(50)),
      full("Gloves", "snowboard"),
      full("Helmet", "snowboard"),
      full(`Snowboard ${words}`),
      ...others,
    ]);
    const found = await find("snowboard", "en", { limit: 100 });
    expect(found.slice(0, 31)).toContain(`Snowboard ${words}`);
    expect(found.slice(31, 33).toSorted()).toEqual(["Gloves", "Helmet"]);
    expect(found.slice(33)).toEqual(["Wax"]);
  });

  it("knows the plural of the usual words of a shop, and mixes no different words", async () => {
    const pairs = Object.entries({
      ...{ dress: "dresses", watch: "watches", box: "boxes", battery: "batteries", shoe: "shoes" },
      ...{ hoodie: "hoodies", tie: "ties", scarf: "scarves", knife: "knives", shelf: "shelves" },
      ...{ lens: "lenses", canvas: "canvases", man: "men's", woman: "womens", child: "children" },
    });
    const others = ["dressing", "shorts", "short", "organic", "organ", "tights", "tight"];
    const { find } = await newStore([...pairs.flat(), ...others].map((word) => named(word)));
    for (const pair of pairs) {
      for (const word of pair) {
        // The words that only start with this one come after it.
        const found = await find(word);
        expect(found.slice(0, 2).toSorted(), word).toEqual(pair.toSorted());
        for (const other of found.slice(2)) expect(other.startsWith(word), word).toBe(true);
      }
    }
    expect(await find("dress")).toHaveLength(3);
    for (const word of others) {
      const [first, ...rest] = await find(word);
      expect(first, word).toBe(word);
      for (const other of rest) expect(other.startsWith(word), word).toBe(true);
    }
  });

  it("accepts errors by the length of a word, and puts exact words first", async () => {
    const { find } = await newStore([
      named("Blue snowboard with a warm jacket"),
      named("Blue snowboart jacket"),
      named("Hat boat snowboard"),
      named("White dress"),
    ]);
    expect(await find("bpat"), "1 error in 4 letters").toEqual(["Hat boat snowboard"]);
    expect(await find("jakket"), "1 error in 6 letters").toHaveLength(2);
    expect(await find("xsnowbord"), "2 errors in 8 letters").toHaveLength(2);
    for (const text of ["hit", "bpt", "jakkot", "snxxbxard", "blue hit"]) {
      expect(await find(text), text).toEqual([]);
    }
    // The end of these words is not a plural.
    for (const text of ["dres", "drses", "whtie"])
      expect(await find(text), text).toEqual(["White dress"]);
    // Both products have "blue" and a similar jacket, and only one has the exact "snowboard".
    expect(await find("blue snowboard jakcet")).toEqual([
      "Blue snowboard with a warm jacket",
      "Blue snowboart jacket",
    ]);
  });

  // The engine refuses a search with too many parts, and each similar word is one part or more.
  it("accepts errors when each word has many similar words", async () => {
    const letters = [..."abcdefghijklmnopqrstuvwxyz"];
    const words = ["stone", "maple", "cloud", "tiger", "piano", "lemon", "river", "chair"];
    const similar = words.flatMap((word) =>
      [0, 2, 4].flatMap((at) => letters.map((x) => word.slice(0, at) + x + word.slice(at + 1))),
    );
    const both = (text: string) => ({ en: text, fr: text });
    const { find } = await newStore([
      ...[0, 1, 2].map((part) => {
        const text = both(similar.filter((_, i) => i % 3 === part).join(" "));
        return product(`similar ${part}`, {}, { title: text, description: text, tags: [text.en] });
      }),
      product("1", {}, { title: both(`${words.join(" ")} snowboard`) }),
    ]);
    for (const locale of ["en", "fr"]) {
      expect(await find(`${words.join(" ")} snowbaord`, locale), locale).toEqual(["1"]);
    }
  });

  it("completes the last word of a search, and gives the full words first", async () => {
    const priced = (title: string, amount: string, changes: Partial<Product> = {}) =>
      product(title, { uk: { amount, currency: "GBP" } }, { title: { en: title }, ...changes });
    const { search, find, complete } = await newStore([
      priced("Carpet", "1"),
      priced("Cardigan", "2"),
      priced("Toy car", "4"),
      priced("Charger", "3", { description: { en: "For a phone in the car" } }),
      priced("Red truck", "5"),
      priced("Red carpet", "6"),
      priced("Scarf", "7"),
    ]);
    // A full word in a description is better than the start of a word in a title.
    expect((await find("car")).slice(0, 2)).toEqual(["Toy car", "Charger"]);
    const all = ["Cardigan", "Carpet", "Charger", "Red carpet", "Toy car"];
    expect((await find("car")).toSorted()).toEqual(all);
    expect((await complete("car")).toSorted()).toEqual(all);
    const counts = [{ by: "price" as const }];
    const { total, counts: [price] = [] } = await search({ text: "car", counts, limit: 1 });
    expect([total, price?.range]).toEqual([5, { min: 1, max: 6 }]);
    const cheap = ["Carpet", "Cardigan", "Charger", "Toy car", "Red carpet"];
    expect(await find("car", "en", { sort: "price_asc" })).toEqual(cheap);

    // The word of a synonym is a full word too. In a title, it is better than "car" in a description.
    const synonyms = await createSynonyms([{ from: ["car"], to: ["truck"] }]);
    const withTruck = await find("car", "en", { synonyms });
    expect(withTruck.slice(0, 3)).toEqual(["Toy car", "Red truck", "Charger"]);
    expect(withTruck).toHaveLength(6);
    expect(await find("red car", "en", { synonyms })).toEqual(["Red truck", "Red carpet"]);
    // The first word has an error, and the last one is not complete.
    expect(await find("rde carp")).toEqual([]);
    expect(await find("trukc")).toEqual(["Red truck"]);
    expect((await find("chargre", "en", { synonyms }))[0]).toBe("Charger");
    // The last word is a small one, so "car" is complete.
    expect(await find("car for", "en", { synonyms })).toEqual(["Toy car", "Red truck", "Charger"]);
  });

  it("gives a synonym the place of the full word also before a number", async () => {
    const { find } = await newStore([
      named("Sneaker 100 pack"),
      named("Insole", { description: { en: "For a sneaker of size 10" } }),
      named("Trainer 10"),
      named("Trainer 105"),
    ]);
    const synonyms = await createSynonyms([{ from: ["sneaker"], to: ["trainer"] }]);
    // "sneaker 10" can also be one word, and then "sneaker" is a part of the last word.
    const found = await find("sneaker 10", "en", { synonyms });
    expect(found.slice(0, 2)).toEqual(["Trainer 10", "Insole"]);
    expect(found.slice(2).toSorted()).toEqual(["Sneaker 100 pack", "Trainer 105"]);
  });

  it("keeps the order of a number with its unit", async () => {
    const { find } = await newStore([
      named("Cast iron competition kettlebell with a handle 16kg"),
      named("Kettlebell 16 kg"),
      named("Kettlebell 160 kg"),
    ]);
    // The start of "16kg" is not better than "16" and "kg" in a short title.
    for (const text of ["16 kg", "kettlebell 16 kg"]) {
      const [first, second] = await find(text);
      expect(first, text).toBe("Kettlebell 16 kg");
      expect(second, text).toContain("16kg");
    }
    // The last word has the synonym, and is also a part of "16kg".
    const synonyms = await createSynonyms([{ from: ["kg"], to: ["kilo"] }]);
    expect((await find("16 kg", "en", { synonyms }))[0]).toBe("Kettlebell 16 kg");
  });

  it("gives each full word the same value when the search accepts typing errors", async () => {
    const described = (title: string, en: string) => named(title, { description: { en } });
    const { find } = await newStore([
      described("Tablet", "With a strap"),
      described("Tablet case", "With a belt"),
      named("Table strip"),
    ]);
    const synonyms = await createSynonyms([{ from: ["strap"], to: ["belt"] }]);
    // Each product has one full word. The last word of the text is not worth more than the first one.
    const found = await find("table strap", "en", { synonyms });
    expect(found[0]).toBe("Table strip");
    expect(found.slice(1).toSorted()).toEqual(["Tablet", "Tablet case"]);
  });

  it("gives the full words first when no product has all words", async () => {
    const { search } = await newStore([
      named("Snowboard"),
      named("Shovel", { description: { en: "A strong shovel for the garden, the yard and snow" } }),
    ]);
    const { products, partial } = await search({ text: "zebra snow" });
    expect(partial).toBe(true);
    expect(products.map(({ id }) => id)).toEqual(["Shovel", "Snowboard"]);
  });

  it("gives the last word no additional value when no product has all words", async () => {
    const { search } = await newStore([
      named("Backpack"),
      named("Poster", { description: { en: "For a wall at school, with a map" } }),
    ]);
    for (const text of ["backpack school", "school backpack", "bakcpack school"]) {
      const { products, partial } = await search({ text });
      expect(partial, text).toBe(true);
      const found = products.map(({ id }) => id);
      expect(found[0], text).toBe(text.startsWith("bak") ? "Poster" : "Backpack");
    }
  });

  // Long texts use much time and memory of the engine, which all stores share.
  it("accepts errors only in the first words of a long text, and in no very long word", async () => {
    const words = [..."abcdefghijklmnopqrst"].map((letter) => letter.repeat(5));
    const long = "abcdefghij".repeat(3);
    const { find } = await newStore([named(words.join(" ")), named(`${long} ${long}k`)]);
    const withError = (at: number) => words.map((word, i) => (i === at ? `${word}x` : word));
    expect(await find(withError(0).join(" "))).toEqual([words.join(" ")]);
    expect(await find(withError(19).join(" "))).toEqual([]);
    expect(await find(withError(19).join("-"))).toEqual([]);
    expect(await find(`x${long.slice(1)}`)).toEqual([`${long} ${long}k`]);
    expect(await find(`x${long.slice(1)}k`)).toEqual([]);
    // The engine compares bytes, and each of these letters has 3.
    const [short, tall] = ["スニーカーブルー", "スニーカーブルー".repeat(3)];
    const japanese = await newStore([named(short), named(tall)]);
    expect(await japanese.find(`${short}ア`, "ja")).toEqual([short]);
    expect(await japanese.find(`ア${tall}`, "ja")).toEqual([]);
    // The parts of a very long code are no longer a phrase.
    expect(await find(words.slice(0, 6).join("-"))).toEqual([words.join(" ")]);
    expect(await find(words.join("-"))).toEqual([]);
  });

  // 8 synonyms with numbers have so many joined words that the engine refuses some searches with an
  // error in a word. The answer then has no synonyms at all.
  it("gives both spellings of a number to the words of the shopper, and not to synonyms", async () => {
    const synonyms = await createSynonyms([{ from: ["weight"], to: ["16 kg"] }]);
    const { find } = await newStore([named("Kettlebell 16kg"), named("Kettlebell 16 kg")]);
    expect(await find("16 kg", "en", { synonyms })).toHaveLength(2);
    expect(await find("weight", "en", { synonyms })).toEqual(["Kettlebell 16 kg"]);
  });

  it("joins only the first 5 pairs of a number and a word", async () => {
    const { complete } = await newStore([named("Weights 1kg 2kg 3kg 4kg")]);
    expect(await complete("1 kg 2 kg 3 kg")).toEqual(["Weights 1kg 2kg 3kg 4kg"]);
    expect(await complete("1 kg 2 kg 3 kg 4 kg")).toEqual([]);
  });

  it("does not need a small word, but puts a product that has it first", async () => {
    const description = { en: "Take a tablet on each day" };
    const titled = (id: string, title: string, more: Partial<Product> = {}) =>
      product(id, {}, { title: { en: title }, description, vendor: "Other", ...more });
    // Products with the same number have the order of their IDs, and the best ones have the last IDs.
    const { find } = await newStore([
      titled("1", "Vitamin C"),
      titled("2", "Vitamin A"),
      titled("3", "Shoes"),
      titled("4", "Shoes", { vendor: "On" }),
    ]);
    expect(await find("vitamin a")).toEqual(["2", "1"]);
    expect(await find("vitamni a")).toEqual(["2", "1"]);
    expect(await find("on shoes")).toEqual(["4", "3"]);
  });

  it("shows no similar or partial products when a filter excludes the correct ones", async () => {
    const typed = (title: string, type: string) =>
      product(title, {}, { title: { en: title }, productType: { en: type } });
    const { find, search } = await newStore([
      typed("Warm hat for long winter days", "Hats"),
      typed("Worm hat for long winter days", "Toys"),
      typed("Hat for long winter nights", "Toys"),
      typed("Hat", "Bags"),
    ]);
    const types = (type: string): Partial<SearchQuery> => ({
      filters: [{ by: "productType", values: [type] }],
    });
    // The first text is short, and the second one is long.
    for (const [exact, similar] of [
      ["warm hat", "wrarm hat"],
      ["warm hat for long winter days", "wrarm hat for long winter days"],
    ] as const) {
      expect(await find(exact, "en", types("Toys")), exact).toEqual([]);
      expect(await find(similar), similar).toEqual(["Warm hat for long winter days"]);
      expect(await search({ text: similar, ...types("Bags") }), similar).toMatchObject({
        products: [],
      });
    }
  });

  /** The engine gives a rare word a higher score, so a small store does not show each fault. */
  const others = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      product(
        `other ${i}`,
        {},
        {
          title: { en: `Large blue mug with two handles for coffee and tea ${i}` },
          productType: { en: "Mugs" },
        },
      ),
    );

  it("puts a product with the small word first in a store with many similar ones", async () => {
    // The titles with the correct letter are the longest ones.
    const vitamins = [..."ABCDEFGHIJ"].flatMap((letter) =>
      [1, 2, 3].map((each) => {
        const use =
          " for good skin and strong eyes in one daily dose of small green vegan capsules";
        const more = letter === "A" ? use : "";
        const title = { en: `Vitamin ${letter}${more} ${each}` };
        return product(`${letter}${each}`, {}, { title, productType: { en: "Vitamins" } });
      }),
    );
    const { find } = await newStore([...vitamins, ...others(110)]);
    const found = await find("vitamin a");
    expect(found.slice(0, 3).sort()).toEqual(["A1", "A2", "A3"]);
  });

  it("puts the products of a type first in a store with many products", async () => {
    // Only the type has the word "snowboard", and the titles of the boots are short.
    const typed = (id: string, title: string, type: string) =>
      product(id, {}, { title: { en: title }, productType: { en: type } });
    const boards = [1, 2, 3].map((each) => {
      const title = `All mountain freestyle ride with a soft nose for deep snow ${each}`;
      return typed(`board ${each}`, title, "Snowboards");
    });
    const boots = [1, 2, 3].map((each) =>
      typed(`boot ${each}`, "Snowboard boots", "Snowboard Boots"),
    );
    const { find } = await newStore([...boots, ...boards, ...others(1000)]);
    for (const text of ["snowboard", "snowbord"]) {
      const found = await find(text);
      expect(found.slice(0, 3).sort(), text).toEqual(boards.map(({ id }) => id));
    }
  });

  it("does not prefer the rare type when each word of the text is a type", async () => {
    const typed = (id: string, title: string, type: string) =>
      product(id, {}, { title: { en: title }, productType: { en: type } });
    const lamps = Array.from({ length: 200 }, (_, i) =>
      typed(`lamp ${i}`, `Table lamp with a brass foot ${i}`, "Lamps"),
    );
    const tables = Array.from({ length: 8 }, (_, i) =>
      typed(`table ${i}`, `Oak side table with a small lamp ${i}`, "Tables"),
    );
    const { find } = await newStore([...tables, ...lamps, ...others(300)]);
    for (const text of ["table lamp", "tabel lamp", "table lapm"]) {
      const found = await find(text);
      expect(new Set(found.map((id) => id.split(" ")[0])), text).toEqual(new Set(["lamp"]));
    }
  });

  it("does not prefer a German type that has two different letters", async () => {
    const typed = (title: string, type: string) =>
      product(title, {}, { title: { de: title }, productType: { de: type } });
    const cakes = [typed("Torte mit Obst", "Kuchen"), typed("Torte mit Obst und Sahne", "Torf")];
    const { find } = await newStore(cakes);
    expect(await find("tortte", "de")).toEqual(cakes.map(({ id }) => id));
  });

  it("needs the exact parts of a code in their order", async () => {
    const variant = (sku: string) => ({
      ...{ id: sku, sku, available: true, options: [], prices: {} },
    });
    const { find, complete } = await newStore([
      named("One", { variants: [variant("AB-12-34"), variant("AB-56-78")] }),
      named("Two", { variants: [variant("ABCDEFGH")] }),
      named("T shirt"),
      named("Tshirt"),
    ]);
    for (const text of ["AB-12-34", "ab1234", "AB 12 34", "12-34"]) {
      expect(await find(text), text).toEqual(["One"]);
    }
    for (const text of ["AB-12-78", "AB-12-35", "ABCDEFGX"]) {
      expect(await find(text), text).toEqual([]);
    }
    expect(await complete("AB-12-3")).toEqual(["One"]);
    expect(await complete("ABCDE")).toEqual(["Two"]);
    expect((await complete("t-sh")).toSorted()).toEqual(["T shirt", "Tshirt"]);
    expect((await find("t-shirt")).toSorted()).toEqual(["T shirt", "Tshirt"]);
  });

  it("uses the rules of English for each text in English, and only there", async () => {
    const shirt = { fr: "Les robes de nuit", en: "The night dress", "en-GB": "The nightgowns" };
    const { find } = await newStore(
      [
        product("1", {}, { title: shirt, vendor: "Example" }),
        product("2", {}, { title: { fr: "Robe nouvel an" } }),
        product("3", {}, { title: { fr: "Robe nouvel hiver" } }),
      ],
      {},
      "fr",
    );
    expect(await find("nouvel an", "fr")).toEqual(["2"]);
    expect(await find("les robes", "fr")).toEqual(["1"]);
    const robes = await find("robe", "fr");
    expect(robes.slice(0, 2).toSorted(), "no plural in French").toEqual(["2", "3"]);
    expect(robes.slice(2), "the start of a different word").toEqual(["1"]);
    expect(await find("a night dresses with example", "en")).toEqual(["1"]);
    expect(await find("nightgown", "en-GB")).toEqual(["1"]);
    // The small words count when a shopper writes in a different language.
    expect(await find("dress for", "fr")).toEqual([]);
  });

  it("has the same form for each word in German as the rules of the merchant", async () => {
    const { index } = await newStore([]);
    const analyze = async (analyzer: string, text: string[]) => {
      const response = await fetch(`${openSearch.url}/${index}/_analyze`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ analyzer, text }),
      });
      const { tokens } = (await response.json()) as {
        tokens: { token: string; position: number }[];
      };
      return tokens;
    };
    // The last ones have the letters of a head at their end, or a form that the stemmer does not know.
    const text = `${GERMAN_PRODUCTS.flat().join(" ")} Hersteller Dessertteller Zufuhr Taucheruhr
      verriegeln abzudecken einzubetten Schlüsselring anbringen Plattenspieler Übertopf überdecken
      Kaffeegenuss Haselnuss Kanne Messer Drucker Wolle Matte Weste Buche Kocher
      Maschinenwäsche einrühren waschen Wäsche Halter halten Reiniger reinigen Leiter Roller Sieb
      sieben Wanne weitere Werkbank Allzweckmesser`;
    const endings = ["", "e", "en", "ern", "es", "s", "est", "innen"];
    const words = [...new Set(text.match(/\p{L}+/gu))].flatMap((word) =>
      endings.map((ending) => word + ending),
    );
    const forms = await analyze("german_search", words);
    expect(forms.map(({ token }) => token)).toEqual(keysOf(words, "de"));

    const heads = words.flatMap((word) => splitCompound(word, "de")?.head ?? []);
    expect(heads.length).toBeGreaterThan(400);
    const inIndex = Map.groupBy(await analyze("german", words), ({ position }) => position);
    expect([...inIndex.values()].flatMap(([, head]) => head?.token ?? [])).toEqual(
      keysOf(heads, "de"),
    );
  });

  it("ignores accents and case, and finds words of languages without spaces", async () => {
    const { find, complete } = await newStore([
      named("sneaker", {
        title: { en: "sneaker", ja: "赤いスニーカー", el: "ΚΌΚΚΙΝΑ ΠΑΠΟΎΤΣΙΑ" },
        vendor: "NIKE",
      }),
      named("Größe Übergröße", { description: { en: "Cafe\u0301 İstanbul" } }),
    ]);
    // The vendor is only in the default language, which has different rules.
    for (const text of ["NIKEスニーカー", "赤いNIKE", "ｎｉｋｅ"]) {
      expect(await find(text, "ja"), text).toEqual(["sneaker"]);
    }
    expect(await complete("NIKEスニ", { locale: "ja" })).toEqual(["sneaker"]);
    expect(await find("κοκκινα παπούτσια", "el")).toEqual(["sneaker"]);
    for (const text of ["GRÖSSE", "ubergrosse", "café", "istanbul"]) {
      expect(await find(text), text).toEqual(["Größe Übergröße"]);
    }
  });

  it("completes only the last word, also a long one, and puts complete words first", async () => {
    const long = "Donaudampfschifffahrtskapitän";
    const { complete } = await newStore([
      named(`${long} hat`, { description: { en: "Waterproof" } }),
      named("Boots"),
      named("Boo"),
      named("Bootleg jeans"),
    ]);
    for (let length = 1; length <= long.length; length++) {
      const text = long.slice(0, length);
      expect(await complete(text), text).toEqual([`${long} hat`]);
    }
    expect((await complete("boo"))[0]).toBe("Boo");
    expect((await complete("boots"))[0]).toBe("Boots");
    expect(await complete("boo", { limit: 1 })).toHaveLength(1);
    expect(await complete("boo jeans")).toEqual([]);
    expect(await complete("boot for the je")).toEqual([]);
    expect(await complete("bootleg for the")).toEqual(["Bootleg jeans"]);
    // A description helps only with complete words.
    expect(await complete("waterproof")).toEqual([`${long} hat`]);
    expect(await complete("wat")).toEqual([]);
  });

  it("completes a number with its unit, after the products with the text itself", async () => {
    // In each field, the engine tries only 10 words for the start of a word. These words come before
    // "kg", "mm" and "b07x9".
    const others = ["ka", "ma", "b00"].flatMap((start) =>
      Array.from("abcdefghijkl", (letter) => `${start}${letter}`),
    );
    const { index, find, complete } = await newStore([
      named("Chalk", { tags: ["16 kg"] }),
      named("Kettlebell 16 kg"),
      named("Rope 16kg"),
      named("Rack", { tags: ["16kg"] }),
      named("Bench", { title: { en: "Bench", fr: "Banc 25 kg" } }),
      // The engine makes two words of "5กก".
      named("ข้าว 5 กก"),
      named("ข้าว 50 กรัม"),
      named("Tube 10.5 mm"),
      named("Lamp 9 b07x9"),
      named("Poster 7", { description: { en: "Weighs 16 kg" } }),
      ...others.map((word) =>
        product(word, {}, { title: { en: `Poster ${word}`, fr: `Affiche ${word}` }, tags: [word] }),
      ),
    ]);
    // The limit is for each segment, and a refresh during the write can make two of them.
    for (const path of ["_forcemerge?max_num_segments=1", "_refresh"]) {
      await fetch(`${openSearch.url}/${index}/${path}`, { method: "POST" });
    }
    const sixteen = ["Rope 16kg", "Rack", "Kettlebell 16 kg", "Chalk"];
    expect(await complete("16k")).toEqual(sixteen);
    expect(await complete("16-k")).toEqual(sixteen);
    // The rack and the others with "16" have no French text.
    expect(await complete("16k", { locale: "fr" })).toEqual(sixteen);
    expect(await complete("25k", { locale: "fr" })).toEqual(["Bench"]);
    expect(await complete("ข้าว 5กก")).toEqual(["ข้าว 5 กก"]);
    expect(await complete("chalk 16k")).toEqual(["Chalk"]);
    expect(await complete("10.5m")).toEqual(["Tube 10.5 mm"]);
    expect(await complete("9b")).toEqual(["Lamp 9 b07x9"]);
    expect(await complete("6k")).toEqual([]);
    expect((await find("16k")).toSorted()).toEqual(sixteen.toSorted());
  });

  it("answers each strange text", async () => {
    const { find, complete } = await newStore([named("Hat 🧦")]);
    const nothing = ["\0", '"', "- -", "*", "&", "™", "½", "\u0301", "\ud800", "a".repeat(200)];
    const words = ["shrit ", "ab-", "abcd.", "abcd_", "abcd-efgh ", "靴", "é ", "1 ", "the "];
    const parts = [...words, "1 x ", "1x ", "x1"];
    const long = parts.map((part) => part.repeat(200).slice(0, 200));
    for (const text of [...nothing, ...long]) {
      expect(await find(text), text).toEqual([]);
      expect(await complete(text), text).toEqual([]);
    }
    expect(await find("🧦")).toEqual(["Hat 🧦"]);
    expect(await find("½ ™ hat & \u0301")).toEqual(["Hat 🧦"]);
  });
});
