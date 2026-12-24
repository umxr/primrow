import { getConnInfo } from "@hono/node-server/conninfo";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ApiKey,
  KeyLimitError,
  type KeyOwner,
  type Keys,
  type StoreId,
  UnknownKeyError,
  UnknownStoreError,
} from "@primrow/core";
import {
  COLLECTION_SORT_ORDERS,
  type InTurn,
  MAX_COUNTED_VALUES,
  MAX_RESULTS,
  type SearchEngine,
  SearchEngineError,
  SearchRefusedError,
  type SearchResult,
  SORT_ORDERS,
} from "@primrow/search";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { createMiddleware } from "hono/factory";
import { clientOf } from "./client-address.ts";
import {
  FILTER_RULES,
  filterParameters,
  type NamedCount,
  readFilters,
  refuseFilters,
} from "./filters.ts";
import { bearerTokenOf, content, failure } from "./http.ts";
import { createKeyCache } from "./key-cache.ts";
import { createRateLimiter } from "./rate-limiter.ts";
import { NoTurnError, type Turns } from "./turns.ts";

const RATE = { perSecond: 100, burst: 200 };
const RETRY_AFTER_S = 5;
const RETRY_TURN_AFTER_S = 1;
const LOG_AGAIN_MS = 10_000;
const MAX_KEY_REQUEST_BYTES = 10_000;

/** The login of the platform, for a merchant who has no secret key yet. */
export interface MerchantLogin {
  /** The name of the security scheme in the API description. */
  scheme: string;
  /** Gives undefined when the token is not valid. */
  findStore(token: string): Promise<StoreId | undefined>;
}

export interface ApiDependencies {
  keys: Keys;
  engine: Pick<SearchEngine, "search" | "complete" | "listCollection">;
  /** Shares the engine between the stores and their shoppers. */
  turns: Turns;
  /** The number of proxies in front of the server. Without it, all shoppers of a store are one client. */
  trustedProxies?: number | undefined;
  login: MerchantLogin | undefined;
  /** Gets only IDs and error codes. */
  log?: ((message: string) => void) | undefined;
}

/** A merchant can do the same as a secret key, but only for the endpoints of the keys. */
type Caller = Omit<KeyOwner, "type"> & {
  type: KeyOwner["type"] | "merchant";
  /** One of the many shoppers who use the same public key. Absent when the server cannot know it. */
  shopper?: string | undefined;
};

const PRICE_SORT = "The price is the lowest price of a product. Products without a price are last";
/** For each endpoint that gives products to a storefront. */
const shopperParameters = {
  market: z.string().min(1).max(200).openapi({
    description: "The ID of the market. The answer has only its products and its prices",
    example: "gid://shopify/Market/1",
  }),
  locale: z.string().min(1).max(35).openapi({
    description: "The language. A text without a translation is in the default language",
    example: "en",
  }),
};
const listParameters = {
  ...shopperParameters,
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(24)
    .openapi({
      description: `The products on each page. page * limit can be ${MAX_RESULTS} at most`,
    }),
};
const isInResults = ({ page, limit }: { page: number; limit: number }) =>
  page * limit <= MAX_RESULTS;
const NOT_IN_RESULTS = {
  path: ["page"],
  message: `page * limit can be ${MAX_RESULTS} at most`,
};

const SearchParameters = z
  .object({
    q: z.string().trim().max(200).optional().openapi({
      description:
        "The words of the shopper. A product must have each word. When no product has them, a word can have a typing error. Without words, the answer has all products",
      example: "linen shirt",
    }),
    sort: z.enum(SORT_ORDERS).default("relevance").openapi({ description: PRICE_SORT }),
    ...listParameters,
  })
  .refine(isInResults, NOT_IN_RESULTS);

const CompletionParameters = z.object({
  q: z.string().trim().min(1).max(200).openapi({
    description: "The text that the shopper writes now. The last word can be incomplete",
    example: "linen sh",
  }),
  ...shopperParameters,
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

const CollectionParameters = z
  .object({
    sort: z
      .enum(COLLECTION_SORT_ORDERS)
      .default("collection")
      .openapi({ description: `"collection" is the order of the merchant. ${PRICE_SORT}` }),
    ...listParameters,
  })
  .refine(isInResults, NOT_IN_RESULTS);
const CollectionId = z.object({
  id: z.string().min(1).max(200).openapi({
    description: "The ID of the collection. Encode it, because it can contain a slash",
    example: "gid://shopify/Collection/1",
  }),
});

const amount = () => z.string().openapi({ example: "19.90" });
const Products = z.array(
  z
    .object({
      id: z.string(),
      handle: z.string().optional(),
      title: z.string(),
      vendor: z.string().optional(),
      image: z.object({ url: z.string(), alt: z.string().optional() }).optional(),
      available: z
        .boolean()
        .openapi({ description: "True when a shopper can buy one or more variants" }),
      price: z
        .object({
          min: amount(),
          max: amount(),
          currency: z.string().openapi({ example: "GBP" }),
          compareAt: amount().optional().openapi({
            description: "The price before a reduction, of the variant with the lowest price",
          }),
        })
        .optional()
        .openapi({ description: "Absent when the product has no price in the market" }),
    })
    .openapi("Product"),
);
const SearchResults = z
  .object({
    products: Products,
    total: z.number().int().openapi({ description: "The products on all pages" }),
    page: z.number().int(),
    filters: z
      .array(
        z
          .object({
            filter: z.string().openapi({
              description: "The name of the parameter that selects a value",
              example: "filter.option.Color",
            }),
            label: z.string().optional().openapi({
              description: "The name of an option, in the language of the shopper",
            }),
            values: z
              .array(
                z.object({
                  value: z.string().openapi({ description: "For the address", example: "Red" }),
                  label: z.string().openapi({ description: "For the shopper", example: "Rouge" }),
                  count: z.number().int().openapi({
                    description:
                      "The products that the shopper gets with this value and with all other filters",
                  }),
                }),
              )
              .optional()
              .openapi({
                description: `The value with the most products is first. ${MAX_COUNTED_VALUES} values at most, and each selected value`,
              }),
            min: z.number().optional().openapi({
              description: "The lowest price or number. Absent when no product has one",
            }),
            max: z.number().optional(),
          })
          .openapi("FilterValues"),
      )
      .optional()
      .openapi({ description: "Only when the request has `count`, and in the same order" }),
  })
  .openapi("SearchResults");
const Completions = z.object({ products: Products }).openapi("Completions");

const KeyType = z.enum(["public", "secret"]).openapi({
  description: "A public key can only search. A secret key can also change the keys",
});
const NewKey = z
  .object({
    type: KeyType,
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((name) => !/\p{Cc}/u.test(name), "Use no control characters")
      .openapi({ description: "Only for you", example: "Storefront" }),
  })
  .openapi("NewApiKey");
const Key = z
  .object({
    id: z.string(),
    type: KeyType,
    name: z.string(),
    key: z
      .string()
      .optional()
      .openapi({ description: "Only the answer to a new key contains a secret key" }),
    createdAt: z.iso.datetime(),
  })
  .openapi("ApiKey");
const toKeyAnswer = <T extends ApiKey>({ createdAt, ...key }: T) => ({
  ...key,
  createdAt: createdAt.toISOString(),
});

const refusals = {
  401: failure("The key is not valid, or a secret key is in the address"),
  429: failure(
    "Too many requests, or too many searches at the same time. Wait for the seconds in Retry-After",
  ),
  503: failure("The service is not available now. Wait for the seconds in Retry-After"),
};
const notForPublicKeys = failure("A public key cannot use this endpoint");

function unavailable(c: Context) {
  c.header("Retry-After", String(RETRY_AFTER_S));
  return c.json({ error: "The service is not available now. Try again later." }, 503);
}

export function addApi(
  app: OpenAPIHono,
  { keys, engine, turns, trustedProxies, login, log = () => {} }: ApiDependencies,
): void {
  const findOwner = createKeyCache(keys.findOwner);
  const limitRequests = createRateLimiter(RATE);

  let logAgainAt = 0;
  /** A failure of the engine or the database stops each request, and one line tells it. */
  function logFailure(message: string) {
    if (performance.now() < logAgainAt) return;
    logAgainAt = performance.now() + LOG_AGAIN_MS;
    log(message);
  }

  function databaseFailed(c: Context, error: unknown) {
    const { code, message } = error as Error & { code?: string };
    logFailure(`The database gave no API key: ${code ?? message}`);
    return unavailable(c);
  }

  async function findCaller(token: string, types: Caller["type"][]): Promise<Caller | undefined> {
    const owner = await findOwner(token);
    if (owner || !login || !types.includes("merchant")) return owner;
    const storeId = await login.findStore(token);
    return storeId && { id: storeId, type: "merchant", storeId };
  }

  /** The server of a merchant has one address and searches for many shoppers. */
  function shopperOf(c: Context, { type }: Caller) {
    if (type !== "public" || trustedProxies === undefined) return undefined;
    const socket = getConnInfo(c).remote.address;
    return clientOf({ socket, forwardedFor: c.req.header("x-forwarded-for") }, trustedProxies);
  }

  /** The only place that gives a request its store. It also limits the requests of the caller. */
  const allow = (...types: Caller["type"][]) =>
    createMiddleware<{ Variables: { caller: Caller } }>(async (c, next) => {
      const inAddress = c.req.query("key");
      if (inAddress?.startsWith("sk_")) {
        const error = "Send a secret key only in the Authorization header. Replace this key";
        return c.json({ error }, 401);
      }
      // Only a page of a storefront needs a key in the address.
      const token = bearerTokenOf(c) ?? (types.includes("public") ? inAddress : undefined) ?? "";
      let caller: Caller | undefined;
      try {
        caller = await findCaller(token, types);
      } catch (error) {
        return databaseFailed(c, error);
      }
      if (!caller) return c.json({ error: "The key is not valid" }, 401);

      const shopper = shopperOf(c, caller);
      const waitS = limitRequests(shopper === undefined ? caller.id : `${caller.id} ${shopper}`);
      if (waitS > 0) {
        c.header("Retry-After", String(Math.ceil(waitS)));
        return c.json({ error: "Too many requests" }, 429);
      }
      if (!types.includes(caller.type)) {
        return c.json({ error: "A public key cannot use this endpoint" }, 403);
      }
      // The cache keeps a deleted key for some seconds. The key can then only search.
      if (caller.type === "secret" && !types.includes("public")) {
        const owner = await keys.findOwner(token).catch((error: Error) => error);
        if (owner instanceof Error) return databaseFailed(c, owner);
        if (!owner) return c.json({ error: "The key is not valid" }, 401);
      }
      c.set("caller", { ...caller, shopper });
      return next();
    });

  app.openAPIRegistry.registerComponent("securitySchemes", "publicKey", {
    type: "apiKey",
    in: "query",
    name: "key",
    description:
      "A public key (pk_), for a page of a storefront. A secret key here gives status 401",
  });
  app.openAPIRegistry.registerComponent("securitySchemes", "apiKey", {
    type: "http",
    scheme: "bearer",
    description: "A public key (pk_) or a secret key (sk_). Keep a secret key on your server",
  });
  const keySecurity = [{ apiKey: [] }, ...(login ? [{ [login.scheme]: [] }] : [])];

  // A storefront is on a different origin. The keys have no such header, because no page of a
  // different site must change them.
  for (const path of ["/v1/search", "/v1/autocomplete", "/v1/collections/:id/products"]) {
    app.use(
      path,
      cors({
        origin: "*",
        allowMethods: ["GET"],
        allowHeaders: ["Authorization"],
        exposeHeaders: ["Retry-After"],
        maxAge: 86_400,
      }),
    );
  }

  /** Gives the products, or the reason that there are none. */
  async function answer<T extends object>(
    c: Context,
    { storeId, shopper: client }: Caller,
    find: (inTurn: InTurn) => Promise<T>,
  ) {
    try {
      return c.json(await find((search) => turns.take({ storeId, client }, search)), 200);
    } catch (error) {
      if (error instanceof NoTurnError) {
        c.header("Retry-After", String(RETRY_TURN_AFTER_S));
        return error.isOwnFault
          ? c.json({ error: "Too many searches at the same time" }, 429)
          : c.json({ error: "The service is busy. Try again later." }, 503);
      }
      if (error instanceof SearchRefusedError) {
        return c.json({ error: "q: The text has too many words" }, 400);
      }
      if (!(error instanceof SearchEngineError)) throw error;
      logFailure(`A search of store ${storeId} failed: ${error.code}`);
      return unavailable(c);
    }
  }
  /** Puts the names of the address next to the counts. */
  function toPage({ counts, ...result }: SearchResult, named: NamedCount[], page: number) {
    const filters = counts?.map(({ range, ...count }, index) => ({
      filter: named[index]?.filter ?? "",
      ...count,
      ...range,
    }));
    return { ...result, page, ...(filters && { filters }) };
  }
  const security = [{ publicKey: [] }, { apiKey: [] }];
  const allowShoppers = allow("public", "secret");
  const failures = { 400: failure("A parameter is not valid"), ...refusals };
  const onePage = {
    200: { description: "One page of products", content: content(SearchResults) },
    ...failures,
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/search",
      summary: "Search the products of a store",
      description: FILTER_RULES,
      security,
      middleware: [allowShoppers, readFilters] as const,
      parameters: filterParameters,
      request: { query: SearchParameters },
      responses: onePage,
    }),
    (c) => {
      const { q: text, ...query } = c.req.valid("query");
      const { caller, filters, counts: named } = c.var;
      const counts = named.map(({ one }) => one);
      return answer(c, caller, async (inTurn) => {
        const all = { ...query, text, filters, counts };
        const found = await engine.search(caller.storeId, all, inTurn);
        return toPage(found, named, query.page);
      });
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/autocomplete",
      summary: "Find products while the shopper writes",
      security,
      middleware: [allowShoppers, refuseFilters] as const,
      request: { query: CompletionParameters },
      responses: {
        200: { description: "The best products", content: content(Completions) },
        ...failures,
      },
    }),
    (c) => {
      const { q: text, ...query } = c.req.valid("query");
      const { caller } = c.var;
      return answer(c, caller, async (inTurn) => ({
        products: await engine.complete(caller.storeId, { ...query, text }, inTurn),
      }));
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/collections/{id}/products",
      summary: "List the products of a collection",
      description: `The list is empty when the collection does not exist. ${FILTER_RULES}`,
      security,
      middleware: [allowShoppers, readFilters] as const,
      parameters: filterParameters,
      request: { params: CollectionId, query: CollectionParameters },
      responses: onePage,
    }),
    (c) => {
      const { id: collection } = c.req.valid("param");
      const query = c.req.valid("query");
      const { caller, filters, counts: named } = c.var;
      const counts = named.map(({ one }) => one);
      return answer(c, caller, async (inTurn) => {
        const all = { ...query, collection, filters, counts };
        const found = await engine.listCollection(caller.storeId, all, inTurn);
        return toPage(found, named, query.page);
      });
    },
  );

  app.use(
    "/v1/keys",
    bodyLimit({
      maxSize: MAX_KEY_REQUEST_BYTES,
      onError: (c) => c.json({ error: "The request is too large" }, 413),
    }),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/keys",
      summary: "List the API keys of the store",
      security: keySecurity,
      middleware: allow("secret", "merchant"),
      responses: {
        200: {
          description: "All keys. The oldest one is first",
          content: content(z.object({ keys: z.array(Key) })),
        },
        403: notForPublicKeys,
        ...refusals,
      },
    }),
    async (c) => {
      try {
        return c.json({ keys: (await keys.list(c.var.caller.storeId)).map(toKeyAnswer) }, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/keys",
      summary: "Make a new API key",
      description: "The server cannot show a secret key again, so save it immediately.",
      security: keySecurity,
      middleware: allow("secret", "merchant"),
      request: { body: { content: content(NewKey), required: true } },
      responses: {
        201: { description: "The new key", content: content(Key.required()) },
        400: failure("The request is not valid"),
        403: notForPublicKeys,
        409: failure("The store has too many keys. Delete one first"),
        413: failure("The request is too large"),
        415: failure("The content type is not application/json"),
        ...refusals,
      },
    }),
    async (c) => {
      try {
        const { id, type, storeId } = c.var.caller;
        const madeBy = type === "merchant" ? undefined : id;
        const key = await keys.create(storeId, { ...c.req.valid("json"), madeBy });
        return c.json(toKeyAnswer(key), 201);
      } catch (error) {
        if (error instanceof KeyLimitError) return c.json({ error: error.message }, 409);
        // The key or the store went away after the check.
        if (error instanceof UnknownKeyError || error instanceof UnknownStoreError) {
          return c.json({ error: "The key is not valid" }, 401);
        }
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/keys/{id}",
      summary: "Delete an API key",
      description: "The servers refuse the key after some seconds.",
      security: keySecurity,
      middleware: allow("secret", "merchant"),
      request: { params: z.object({ id: z.string() }) },
      responses: {
        204: { description: "The key is deleted" },
        403: notForPublicKeys,
        404: failure("The store has no key with this ID"),
        ...refusals,
      },
    }),
    async (c) => {
      try {
        return (await keys.remove(c.var.caller.storeId, c.req.valid("param").id))
          ? c.body(null, 204)
          : c.json({ error: "The store has no key with this ID" }, 404);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );
}
