import { expect, it } from "vitest";
import { createPrimrow, PrimrowError, type PrimrowOptions } from "./index.ts";

const RESULTS = { products: [], total: 0, page: 1 };
type Answer = (signal: AbortSignal | null | undefined) => Response;

/** Gives a client, and the addresses of its requests. */
function connect(options: Partial<PrimrowOptions> = {}, answer: Answer = () => json(RESULTS)) {
  const addresses: URL[] = [];
  const send: typeof fetch = async (address, init) => {
    init?.signal?.throwIfAborted();
    addresses.push(new URL(String(address)));
    return answer(init?.signal);
  };
  const defaults = { url: "https://search.test", key: "pk_1", country: "GB", locale: "en" };
  const primrow = createPrimrow({ ...defaults, ...options, fetch: send });
  const lastQuery = () =>
    [...(addresses.at(-1)?.searchParams ?? [])].filter(([name]) => name !== "key").sort();
  return { primrow, addresses, lastQuery };
}
const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
const failureOf = (request: Promise<unknown>) =>
  request.then(
    () => undefined,
    (error) => error,
  );

const PLACE = [
  ["country", "GB"],
  ["locale", "en"],
];

it("sends each parameter, and the default for a parameter without a value", async () => {
  const { primrow, lastQuery } = connect();
  const none = { country: undefined, market: undefined, locale: undefined, sort: undefined };
  await primrow.search({ ...none, filters: undefined });
  expect(lastQuery()).toEqual(PLACE);
  await primrow.collection("1", none);
  expect(lastQuery()).toEqual(PLACE);
  await primrow.autocomplete({ ...none, q: "a", limit: 3 });
  expect(lastQuery()).toEqual([...PLACE, ["limit", "3"], ["q", "a"]].sort());

  await primrow.collection("1", { sort: "price_asc", page: 2, limit: 0, count: ["type", "tag"] });
  const own = ["count=type", "count=tag", "limit=0", "page=2", "sort=price_asc"];
  const all = [...PLACE, ...own.map((pair) => pair.split("="))];
  expect(lastQuery()).toEqual(expect.arrayContaining(all));
  expect(lastQuery()).toHaveLength(all.length);
  await primrow.search({ market: "m", locale: "fr" });
  expect(lastQuery()).toEqual([
    ["locale", "fr"],
    ["market", "m"],
  ]);
});

it("makes a correct address", async () => {
  const { primrow, addresses } = connect({ url: "https://shop.test/primrow//" });
  await primrow.search({ q: "a&b=c + é👕" });
  await primrow.collection("gid://shopify/Collection/1?a#b");
  expect(addresses.map(({ pathname }) => pathname)).toEqual([
    "/primrow/v1/search",
    "/primrow/v1/collections/gid%3A%2F%2Fshopify%2FCollection%2F1%3Fa%23b/products",
  ]);
  expect(addresses[0]?.searchParams.get("q")).toBe("a&b=c + é👕");
});

it("accepts only filters in `filters`, because they can come from the address of a page", async () => {
  const { primrow, addresses, lastQuery } = connect();
  const filters = { "filter.tag": ["a", "b"], "filter.price.max": 0, "filter.vendor": undefined };
  await primrow.search({ filters });
  expect(lastQuery().filter(([name]) => name?.startsWith("filter"))).toEqual([
    ["filter.price.max", "0"],
    ["filter.tag", "a"],
    ["filter.tag", "b"],
  ]);
  for (const name of ["rules", "key", "country", "filter", "x.filter.tag"]) {
    const error = await failureOf(primrow.search({ filters: { ...filters, [name]: "draft" } }));
    expect(error, name).toBeInstanceOf(TypeError);
    expect(error.message).toContain(name);
  }
  expect(addresses).toHaveLength(1);
});

it("tells the reason of each failure", async () => {
  const failure = (body: BodyInit | null, init: ResponseInit) =>
    failureOf(connect({}, () => new Response(body, init)).primrow.search());
  const busy = { status: 429, headers: { "retry-after": "7" } };
  expect(await failure('{"error":"Wait"}', busy)).toMatchObject({
    ...{ name: "PrimrowError", message: "Wait", status: 429, retryAfter: 7 },
  });
  for (const [body, status] of [
    ["<h1>Bad gateway</h1>", 502],
    ['{"error":{"code":1}}', 500],
    ["null", 500],
    ["", 200],
    ["<h1>Log in</h1>", 200],
  ] as const) {
    const error = await failure(body, { status });
    expect(error, body).toBeInstanceOf(PrimrowError);
    expect(error).toMatchObject({ status, retryAfter: undefined });
    expect(error.message).toContain(`status ${status}`);
  }
});

it("stops each type of request, also while the answer arrives", async () => {
  // The answer starts, and does not end.
  const { primrow } = connect({}, (signal) => {
    const body = new ReadableStream({
      start: (stream) => signal?.addEventListener("abort", () => stream.error(signal.reason)),
    });
    return new Response(body);
  });
  const requests = [
    (signal: AbortSignal) => primrow.search({}, { signal }),
    (signal: AbortSignal) => primrow.autocomplete({ q: "a" }, { signal }),
    (signal: AbortSignal) => primrow.collection("1", {}, { signal }),
  ];
  for (const start of requests) {
    expect(await failureOf(start(AbortSignal.abort()))).toMatchObject({ name: "AbortError" });
    expect(await failureOf(start(AbortSignal.timeout(20)))).toMatchObject({ name: "TimeoutError" });
  }
});
