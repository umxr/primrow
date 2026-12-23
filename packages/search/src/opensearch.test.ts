import { randomUUID } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Price, Product, StoreId } from "@primrow/core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startOpenSearch, type TestEngine } from "../../../tests/acceptance/opensearch.ts";
import { toDocument } from "./document.ts";
import type { CollectionQuery, SearchEngine, SearchQuery } from "./engine.ts";
import { createOpenSearchEngine } from "./opensearch.ts";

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
  ) {
    const id = randomUUID() as StoreId;
    const index = await engine.createIndex(id);
    const collectionsOf = (productId: string) =>
      Object.entries(collections).flatMap(([id, ranks]) => {
        const rank = ranks[productId];
        return rank === undefined ? [] : [{ id, rank }];
      });
    const writes = products.map((each) => ({
      id: each.id,
      revision: 1,
      document: toDocument(each, "en", collectionsOf(each.id)),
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
    return { id, index, search, listCollection };
  }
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
    const { id, index, search, listCollection } = await newStore([product("1", {})]);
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

    // The index of an older server has no cards until the indexer replaces it.
    await openSearch.request("DELETE", `/${index}`);
    await openSearch.request("PUT", `/${index}`);
    await fetch(`${openSearch.url}/${index}/_doc/1?refresh=true`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publishedIn: "uk", text: { title: { default: "Hat" } } }),
    });
    await engine.makeLive(id, index);
    await expect(search()).rejects.toMatchObject({ name: "SearchEngineError", code: "old_index" });
    // An empty list would tell the shoppers that the collection has no products.
    await expect(listCollection()).rejects.toMatchObject({ name: "SearchEngineError" });
  });
});
