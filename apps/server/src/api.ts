import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ApiKey,
  type Author,
  type Catalog,
  type Events,
  hasKeyFormat,
  hasRole,
  KeyLimitError,
  type KeyOwner,
  type Keys,
  type Login,
  MAX_VERSIONS,
  type Markets,
  NotOwnerError,
  type People,
  PeopleConflictError,
  type PublishedVersion,
  type Reports,
  ROLES,
  type Role,
  type RuleSets,
  StaleVersionError,
  type StoreId,
  UnknownStoreError,
  type Usage,
  type Use,
  type Webhook,
  WebhookLimitError,
  type Webhooks,
} from "@primrow/core";
import {
  COLLECTION_SORT_ORDERS,
  expandGroups,
  type Filter,
  type InTurn,
  type ListQuery,
  MAX_COUNTED_VALUES,
  MAX_RESULTS,
  type SearchEngine,
  SearchEngineError,
  SearchRefusedError,
  type SearchResult,
  SORT_ORDERS,
} from "@primrow/search";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { BILLING_DESCRIPTION, BillingAnswer } from "./billing.ts";
import { createBodyReader, LARGE_REQUESTS, MAX_SMALL_BODY_BYTES, readBody } from "./body-reader.ts";
import { CheckError, createCheckedCache, keep, WrongKeysError } from "./checked-cache.ts";
import { clientOfRequest, siteOf } from "./client-address.ts";
import { countLines, EVENTS_DESCRIPTION, MAX_LINES, NewEvents } from "./events.ts";
import {
  FILTER_RULES,
  FIXED_FILTERS,
  filterParameters,
  MAX_FILTERS_BYTES,
  OF_STORE,
  OneStoreFilter,
  readFilters,
  refuseFilters,
  sizeOf,
  useStoreFilters,
} from "./filters.ts";
import {
  bearerTokenOf,
  content,
  failure,
  problemsOf,
  readJson,
  refuseAfterRemoval,
  refuseTurn,
  wellFormed,
} from "./http.ts";
import { isOnePlace, NOT_ONE_PLACE, type Place, placeFields } from "./place.ts";
import { createRateLimiter } from "./rate-limiter.ts";
import { REPORT_DESCRIPTION, Report, ReportParameters, toReportAnswer } from "./reports.ts";
import {
  type ActiveListRules,
  type ActiveRules,
  type Audience,
  activate,
  dateTime,
  judgeRedirects,
  judgeSynonyms,
  NewEntries,
  newRuleSetShape,
  type PlacesOfList,
  RULES_DESCRIPTION,
  ruleSetShape,
  Verdict,
} from "./rules.ts";
import { shareReads } from "./shared-reads.ts";
import { createTurns, NoTurnError, type Turns } from "./turns.ts";
import { StoreUsage, USAGE_DESCRIPTION } from "./usage.ts";
import { refuseWebhookUrl } from "./webhooks.ts";

const RATE = { perSecond: 100, burst: 200 };
/** Some shoppers can share one address. One of them makes a few events for each page. */
const EVENT_RATE = { perSecond: 5, burst: 300 };
/** For all shoppers together, when the server does not know their addresses. */
const STORE_EVENT_RATE = { perSecond: 100, burst: 2000 };
/**
 * One address, or all IPv6 networks of one customer, get this part of the events of a store at once,
 * and again during the next 24 hours.
 */
const ADDRESS_PART = 1 / 20;
const DAY_S = 86_400;
/** For all stores together. A name stays for 24 hours, so there are many. They need 35 MB. */
const MAX_ADDRESSES = 200_000;
/** For one key. The cache of the keys knows the mark before the next attempt. */
const LIVE_MARK_RATE = { perSecond: 0.1, burst: 1 };
const RETRY_AFTER_S = 5;
const LOG_AGAIN_MS = 10_000;
const isLarge = (bytes: number) => bytes > MAX_SMALL_BODY_BYTES;
/** All parts of a draft without the filters, which have their own limit. */
const MAX_RULES_BYTES = 1_000_000;
/** The body of each other endpoint is small. */
const MAX_BODY_BYTES = new Map([
  ["/v1/events", 50_000],
  // Enough for all rules of one list. The server activates them again for each request.
  ["/v1/preview/search", 200_000],
  // The page also sends the number of the draft, and a draft can have both limits.
  ["/v1/rules/draft", MAX_RULES_BYTES + MAX_FILTERS_BYTES + 1000],
  ["/v1/rules/draft/check", MAX_RULES_BYTES],
]);
/** The check of so many rules can need half a second, so a store has one such request at a time. */
const MAX_LARGE_WAIT_MS = 5000;
/** The large bodies in memory. One store can have only a part, so the others can always save. */
export const MAX_LARGE_BYTES = { total: 60_000_000, perOwner: 10_000_000 };
/** Only some merchants examine their draft at the same time. */
const MAX_DRAFTS = 100;

/** One way to know which person sends a request, for example the token of a platform. */
export interface PersonLogin {
  /** The name of the security scheme in the API description. */
  scheme: string;
  /** An owner must permit such a login for each person. */
  isOutsidePlatform: boolean;
  /**
   * Gives undefined when the request does not contain a valid login of this type. Throws an
   * HTTPException when a different site sent the request.
   */
  findPerson(c: Context): Promise<{ id: string; storeId: StoreId; hasLeft?: true } | undefined>;
}

export interface ApiDependencies {
  keys: Keys;
  people: People;
  markets: Markets;
  catalog: Pick<Catalog, "forStore">;
  ruleSets: RuleSets;
  events: Events;
  reports: Pick<Reports, "read">;
  usage: Pick<Usage, "count" | "read">;
  engine: Pick<
    SearchEngine,
    "search" | "complete" | "listCollection" | "markRules" | "listFilters"
  >;
  /** Shares the engine between the stores and their shoppers. */
  turns: Turns;
  /** Absent when the server has no connection to a shop platform. */
  collectionOrders?: CollectionOrders | undefined;
  /** Absent as above, and when the server does not know its public address. */
  orderTracking?: OrderTracking | undefined;
  /** Absent when no merchant pays through a shop platform. */
  billing?: Billing | undefined;
  /** Absent when the server has no key to encrypt the secrets. */
  webhooks?: Webhooks | undefined;
  /** Permits an address in the private network of the server. */
  webhooksToPrivate?: boolean;
  /** The number of proxies in front of the server. Without it, all shoppers of a store are one client. */
  trustedProxies?: number | undefined;
  /** For one store. `events` has the same limit. */
  maxEventsPerDay: number;
  logins: PersonLogin[];
  /** Gets only IDs and error codes. */
  log?: ((message: string) => void) | undefined;
}

const KeptOrders = z
  .object({
    permitted: z.boolean().openapi({
      description: "True when the app has the permission to change collections in the shop",
    }),
    collections: z.array(
      z.object({
        id: z.string(),
        state: z.enum(["waiting", "written", "failed", "ending"]).openapi({
          description:
            'The order is not in the shop yet ("waiting"), it was there ("written"), the server tries again ("failed"), or the shop gets the order of the merchant again ("ending")',
        }),
        failure: z.enum(["not_permitted", "refused", "unavailable"]).optional().openapi({
          description: "The reason that the order, or its end, is not in the shop yet",
        }),
      }),
    ),
  })
  .openapi("CollectionOrders");

/** The order of the collections on the pages of the shop platform, such as Shopify. */
interface CollectionOrders {
  read(storeId: StoreId): Promise<z.infer<typeof KeptOrders>>;
  start(storeId: StoreId, collectionId: string): Promise<"started" | "not_permitted" | "too_many">;
  stop(storeId: StoreId, collectionId: string): Promise<boolean>;
}

/** The plan that a merchant pays for in the shop platform. */
interface Billing {
  read(storeId: StoreId): Promise<BillingAnswer>;
}

const Tracking = z
  .object({
    state: z.enum(["on", "waiting", "off"]).openapi({
      description:
        'The shop tells the cart and the orders ("on"), it tells them after some minutes ("waiting"), or the merchant did not permit it ("off")',
    }),
  })
  .openapi("OrderTracking");
type TrackingState = z.infer<typeof Tracking>["state"];

/** Without an answer of the platform, these throw an error of the connector. */
interface OrderTracking {
  read(storeId: StoreId): Promise<TrackingState>;
  start(storeId: StoreId): Promise<TrackingState>;
  /** False when the connector has no access to a part of the shop, which then still counts. */
  stop(storeId: StoreId): Promise<boolean>;
}

/** A person can do what the role permits, but cannot search. */
type Caller = Omit<KeyOwner, "type" | "isLive"> & {
  type: KeyOwner["type"] | "person";
  /** Only a key has it. */
  isLive?: boolean;
  /** Only a person has a role. */
  role?: Role;
  isOutsidePlatform?: boolean;
  /** One of the many shoppers who use the same public key. Absent when the server cannot know it. */
  shopper?: string | undefined;
};

/** Without the information, the stricter check applies. */
const loginOf = ({ id, isOutsidePlatform = true }: Caller): Login => ({ id, isOutsidePlatform });

const PRICE_SORT = "The price is the lowest price of a product. Products without a price are last";
/** For each endpoint that gives products to a storefront. */
const shopperParameters = {
  ...placeFields,
  locale: z.string().min(1).max(35).openapi({
    description: "The language. A text without a translation is in the default language",
    example: "en",
  }),
};
const draftParameter = {
  rules: z.enum(["draft"]).optional().openapi({
    description:
      "Shows the draft of the rules and not the published version. Only for a secret key",
  }),
};
const liveParameter = {
  live: z.enum(["true"]).optional().openapi({
    description:
      "Tells that all shoppers can see this page, so it is not in an editor or a preview. Primrow remembers the first good answer of a public key to such a page, and nothing about the shopper",
  }),
};
const previewParameter = {
  at: dateTime.optional().openapi({
    description:
      "Shows the list with the rules that operate at this time. The products, the prices and the stock are those of now. Without it, the time is now",
    example: "2027-11-26T09:00:00Z",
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

const SearchOfList = z
  .object({
    q: z.string().trim().max(200).optional().openapi({
      description:
        "The words of the shopper. A product must have each word. The last word can be incomplete, and the products with the full word come first. When no product has them, a word can have a typing error. Then a product can have only some of the words, and the answer has `partial`. Without words, the answer has all products",
      example: "linen shirt",
    }),
    sort: z.enum(SORT_ORDERS).default("relevance").openapi({ description: PRICE_SORT }),
    ...listParameters,
  })
  .refine(isOnePlace, NOT_ONE_PLACE)
  .refine(isInResults, NOT_IN_RESULTS);
const SearchParameters = SearchOfList.safeExtend({ ...draftParameter, ...liveParameter });
const SearchPreviewParameters = SearchOfList.safeExtend(previewParameter);

const CompletionParameters = z
  .object({
    q: z.string().trim().min(1).max(200).openapi({
      description: "The text that the shopper writes now. The last word can be incomplete",
      example: "linen sh",
    }),
    ...shopperParameters,
    ...draftParameter,
    limit: z.coerce.number().int().min(1).max(20).default(5),
  })
  .refine(isOnePlace, NOT_ONE_PLACE);

const PageOfCollection = z
  .object({
    sort: z
      .enum(COLLECTION_SORT_ORDERS)
      .default("collection")
      .openapi({ description: `"collection" is the order of the merchant. ${PRICE_SORT}` }),
    ...listParameters,
  })
  .refine(isOnePlace, NOT_ONE_PLACE)
  .refine(isInResults, NOT_IN_RESULTS);
const CollectionParameters = PageOfCollection.safeExtend({ ...draftParameter, ...liveParameter });
const CollectionPreviewParameters = PageOfCollection.safeExtend(previewParameter);
const CollectionId = z.object({
  id: z.string().min(1).max(200).openapi({
    description: "The ID of the collection. Encode it, because it can contain a slash",
    example: "gid://shopify/Collection/1",
  }),
});

const amount = () => z.string().openapi({ example: "19.90" });
const OneProduct = z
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
  .openapi("Product");
const SearchResults = z
  .object({
    products: z.array(OneProduct),
    total: z.number().int().openapi({ description: "The products on all pages" }),
    page: z.number().int(),
    partial: z.literal(true).optional().openapi({
      description:
        "Only in a search. No product has all words of `q`, so these products have only some of them, and a product that the merchant pinned can have none. Tell the shopper",
    }),
    redirect: z.string().optional().openapi({
      description:
        "Only in a search. The page that the merchant wants to show for this text, and not the products",
      example: "/pages/delivery",
    }),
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
const Completions = z.object({ products: z.array(OneProduct) }).openapi("Completions");
const Preview = SearchResults.extend({
  products: z.array(
    OneProduct.extend({
      rule: z.enum(["pin", "bury", "boost"]).optional().openapi({
        description:
          "The action of the draft for the product. It gives the product its place, but not in an order by price. Absent when it has none",
      }),
    }).openapi("PreviewProduct"),
  ),
  draft: z
    .object({
      version: z.number().int().openapi({ description: "0 for rules that nobody saved" }),
      rules: z.array(z.number().int()).openapi({
        description:
          "The rules that operate in this list, as places in the `rules` of the draft. The first place is 0",
        example: [0, 3],
      }),
      otherTimes: z.array(z.number().int()).openapi({
        description: "The rules of this list that operate only at a different time",
        example: [5],
      }),
      otherMarkets: z
        .array(z.number().int())
        .optional()
        .openapi({
          description:
            "The rules of this list that operate only for the shoppers of a different market. Absent when there are none",
          example: [6],
        }),
    })
    .openapi({ description: "The draft that gave this list" }),
}).openapi("Preview");

const StoreAnswer = z
  .object({
    locale: z.string().openapi({ description: "The default language", example: "en" }),
    isStopped: z.boolean().openapi({
      description:
        "The operator of the server stopped Primrow for this store, so shoppers get no products from it. `/v1/billing` tells the stop of a store without a plan",
    }),
    markets: z
      .array(
        z.object({
          id: z.string(),
          currency: z.string().openapi({ example: "GBP" }),
          countries: z.array(z.string()).openapi({ example: ["GB", "IE"] }),
        }),
      )
      .openapi({
        description:
          "When the platform has a market for all other countries, it is the first one. A new market can have no products until the import is complete",
      }),
  })
  .openapi("Store");
/** The database refuses the character zero. */
const searchText = z
  .string()
  .max(200)
  .refine((text) => !text.includes("\0"), "The text has a character that is not permitted");
const MAX_NAMED = 100;
const idsOf = (type: "Product" | "Collection") =>
  z
    // One value in the address is a text, and more values are a list.
    .preprocess(
      (value) => (typeof value === "string" ? [value] : value),
      z.array(searchText.min(1)).min(1).max(MAX_NAMED),
    )
    .openapi({
      type: "array",
      items: { type: "string" },
      maxItems: MAX_NAMED,
      description: `Repeat the parameter for more IDs. ${MAX_NAMED} at most`,
      example: [`gid://shopify/${type}/1`],
    });
const FindCollections = z.object({
  id: idsOf("Collection").optional(),
  q: searchText.trim().optional().openapi({
    description: "A part of the title. Without it, the answer has all collections",
  }),
  page: z.coerce.number().int().min(1).max(MAX_RESULTS).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(24),
});
const Collections = z
  .object({
    collections: z.array(
      z
        .object({
          id: z.string(),
          title: z.string().openapi({ description: "In the default language of the store" }),
          products: z.number().int().openapi({ description: "Also counts the drafts" }),
        })
        .openapi("Collection"),
    ),
    total: z.number().int().openapi({ description: "The collections on all pages" }),
    page: z.number().int(),
  })
  .openapi("Collections");
const ProductIds = z.object({ id: idsOf("Product") });
const NamedProducts = z
  .object({
    products: z.array(
      z
        .object({
          id: z.string(),
          title: z.string().openapi({ description: "In the default language of the store" }),
          image: z.object({ url: z.string() }).optional(),
          isPublished: z
            .boolean()
            .openapi({ description: "False when no market has the product, such as a draft" }),
        })
        .openapi("NamedProduct"),
    ),
  })
  .openapi("NamedProducts");

const KeyType = z.enum(["public", "secret"]).openapi({
  description:
    "A public key can only search and send events. A secret key can also change the search of the store",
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
const RoleName = z.enum(ROLES).openapi({
  description:
    "A viewer reads all. An editor also changes the filters and the rules. An owner also changes the keys and the roles",
});
const PersonAnswer = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string().optional().openapi({ description: "Only a verified address" }),
    role: RoleName,
    signIn: z.boolean().openapi({
      description: "The person can also sign in with the email address, without the platform",
    }),
    isInvited: z.boolean().openapi({
      description: "An owner invited the email address, and no platform knows the person yet",
    }),
    isYou: z.boolean().openapi({ description: "True for the person who asks" }),
    invitedBy: z.array(z.string()).optional().openapi({
      description:
        "The IDs of the people who led to the invitation. The last one invited this person, the one before invited that one, and so on. The IDs stay after the removal of these people. Absent when nobody invited the person, and for an invitation from before the server recorded this",
    }),
    raisedBy: z.array(z.string()).optional().openapi({
      description:
        "The IDs of the people who led to a higher role or to the sign-in of this person. The last one gave it, and the others led to the access of these people. The IDs stay after the removal of these people. Absent when nobody did this, after the person is a viewer without a sign-in again, and for a change from before the server recorded this",
    }),
  })
  .openapi("Person");
/** The largest number that the database accepts. */
const versionNumber = z.number().int().min(0).max(2_147_483_647);
const AvailableFilters = z
  .object({
    filters: z.array(z.object({ name: z.string().openapi({ example: "option.Color" }) })),
    partial: z
      .literal(true)
      .optional()
      .openapi({ description: "The store can have more options than this list" }),
  })
  .openapi("AvailableFilters");
const NewDraft = z
  .strictObject({
    ...newRuleSetShape,
    basedOn: versionNumber.optional().openapi({
      description:
        "The version that you changed. When the draft has a different version now, the server refuses the request, and the changes of the other person stay",
    }),
  })
  .openapi("NewRuleDraft");
const UnsavedRules = z.strictObject(newRuleSetShape).openapi("UnsavedRules");
const Draft = z
  .object({
    version: versionNumber.openapi({ description: "0 when the store has no rules yet" }),
    published: z.boolean().openapi({ description: "True when the shoppers have this version" }),
    ...ruleSetShape,
  })
  .openapi("RuleDraft");
const AuthorAnswer = z
  .object({ type: z.enum(["person", "key"]), id: z.string() })
  .openapi("RuleAuthor", { description: "The lists of the people and of the keys have the names" });
const Published = z
  .object({
    version: versionNumber,
    publishedAt: z.iso.datetime(),
    publishedBy: AuthorAnswer.optional().openapi({
      description: "Absent for a version from before the server recorded this",
    }),
    changedBy: z.array(AuthorAnswer).openapi({
      description:
        "All who changed the draft after the version before this one. Empty for a restored version, and for a version from before the server recorded this",
    }),
    restoredFrom: versionNumber.optional().openapi({
      description: "The older version that has the same content",
    }),
  })
  .openapi("PublishedRules");
const toPublishedAnswer = <T extends PublishedVersion>({ publishedAt, ...rest }: T) => ({
  ...rest,
  publishedAt: publishedAt.toISOString(),
});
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
    madeBy: AuthorAnswer.optional().openapi({
      description:
        "The person who made this key. Absent for a key that Primrow made itself, and for a key from before the server recorded this",
    }),
    invitedBy: z.array(z.string()).optional().openapi({
      description:
        "The IDs of the people who led to the access of this person, as `invitedBy` and `raisedBy` in the list of the people",
    }),
  })
  .openapi("ApiKey");
const toKeyAnswer = <T extends ApiKey>({ createdAt, ...key }: T) => ({
  ...key,
  createdAt: createdAt.toISOString(),
});

const WebhookAnswer = z
  .object({
    id: z.string(),
    url: z.string(),
    createdAt: z.iso.datetime(),
    waiting: z.number().int().openapi({
      description: "The number of messages that your server did not accept until now",
    }),
    madeBy: AuthorAnswer.optional().openapi({
      description:
        "The person or the secret key that made this webhook. Absent for a webhook from before the server recorded this",
    }),
    ledBy: z.array(z.string()).optional().openapi({
      description:
        "The IDs of the people who led to this webhook. The last one made it, or made its key. The others led to the access of this person. Absent when the server does not know them",
    }),
    lastAttempt: z
      .object({
        at: z.iso.datetime(),
        status: z.number().int().optional().openapi({ description: "The status of the answer" }),
        error: z.string().optional().openapi({ description: "The reason when there is no answer" }),
      })
      .optional(),
  })
  .openapi("Webhook");
const NewWebhook = WebhookAnswer.extend({
  secret: z.string().openapi({
    description: "Your server examines the signature of each message with it",
    example: "whsec_...",
  }),
}).openapi("NewWebhook");
const toWebhookAnswer = <T extends Webhook>({ createdAt, lastAttempt, ...webhook }: T) => ({
  ...webhook,
  createdAt: createdAt.toISOString(),
  ...(lastAttempt && { lastAttempt: { ...lastAttempt, at: lastAttempt.at.toISOString() } }),
});

const refusals = {
  401: failure("The key is not valid, or a secret key is in the address"),
  429: failure(
    "Too many requests, or too many searches, saves or large requests at the same time. Wait for the seconds in Retry-After",
  ),
  503: failure("The service is not available now. Wait for the seconds in Retry-After"),
};
const notPermitted = failure(
  "A public key cannot use this endpoint, the role of the person does not permit it, or the merchant removed Primrow from the store",
);

function unavailable(c: Context) {
  c.header("Retry-After", String(RETRY_AFTER_S));
  return c.json({ error: "The service is not available now. Try again later." }, 503);
}

/** A merchant who moves to a different app has two for some time. Only one of them does the work. */
const TWO_APPS = "If the store has two Primrow apps, use the one that you installed last.";

export function addApi(
  app: OpenAPIHono,
  {
    keys,
    people,
    markets,
    catalog,
    ruleSets,
    events,
    reports,
    usage,
    engine,
    turns,
    collectionOrders,
    orderTracking,
    billing,
    webhooks,
    webhooksToPrivate = false,
    trustedProxies,
    maxEventsPerDay,
    logins,
    log = () => {},
  }: ApiDependencies,
): void {
  const findOwner = createCheckedCache((key) => keys.findOwner(key), hasKeyFormat);
  /** To activate the rules is slow for a large set, so the server does it only for a new version. */
  async function readRules(storeId: string, state: "draft" | "published", known?: ActiveRules) {
    const newer = await ruleSets.readNewer(storeId as StoreId, state, known?.version);
    return newer.content ? await activate(newer.version, newer.content) : known;
  }
  const findMarkets = createCheckedCache((storeId) => markets.read(storeId as StoreId));
  const findPublishedRules = createCheckedCache<ActiveRules>((storeId, known) =>
    readRules(storeId, "published", known),
  );
  const drafts = new Map<StoreId, ActiveRules>();
  const largeTurns = createTurns({ total: 2, perStore: 1, perClient: 1 }, MAX_LARGE_WAIT_MS);
  /** A small request does not wait for the large ones. */
  const smallTurns = createTurns({ total: 8, perStore: 4, perClient: 4 }, MAX_LARGE_WAIT_MS);
  /** Each change of the count needs some answers of the shop platform, one after the other. */
  const trackingTurns = createTurns({ total: 10, perStore: 1, perClient: 1 }, MAX_LARGE_WAIT_MS);
  const merchantBodies = createBodyReader(MAX_LARGE_BYTES);
  const shopperBodies = createBodyReader(MAX_LARGE_BYTES);
  const limitRequests = createRateLimiter(RATE);
  /** The events must not use the requests that the searches need. */
  const limitEventRequests = createRateLimiter(RATE);
  const limitEvents = createRateLimiter(EVENT_RATE);
  const limitStoreEvents = createRateLimiter(STORE_EVENT_RATE);
  // Each correct request must be possible.
  const addressPart = Math.max(MAX_LINES, maxEventsPerDay * ADDRESS_PART);
  const limitAddressDay = createRateLimiter(
    { perSecond: addressPart / DAY_S, burst: addressPart },
    MAX_ADDRESSES,
  );
  const limitLiveMarks = createRateLimiter(LIVE_MARK_RATE);

  let logAgainAt = 0;
  /** A failure of the engine or the database stops each request, and one line tells it. */
  function logFailure(message: string) {
    if (performance.now() < logAgainAt) return;
    logAgainAt = performance.now() + LOG_AGAIN_MS;
    log(message);
  }

  function databaseFailed(c: Context, error: unknown) {
    const { code, message } = error as Error & { code?: string };
    logFailure(`The database gave no answer: ${code ?? message}`);
    return unavailable(c);
  }

  async function findCaller(
    c: Context,
    token: string,
    types: Caller["type"][],
    client: string | undefined,
  ): Promise<Caller | undefined> {
    const owner = await findOwner(token, client);
    if (owner || !types.includes("person")) return owner;
    for (const { findPerson, isOutsidePlatform } of logins) {
      const person = await findPerson(c);
      if (!person) continue;
      const role = await people.findRole(person.storeId, { id: person.id, isOutsidePlatform });
      return role && { ...person, type: "person", role, isOutsidePlatform };
    }
    return undefined;
  }

  const refuseRole = (c: Context, least: Role) =>
    c.json({ error: `Your role does not permit this. You need the role "${least}"` }, 403);

  function refuseRate(c: Context, waitS: number, error: string) {
    c.header("Retry-After", String(Math.ceil(waitS)));
    return c.json({ error }, 429);
  }

  /**
   * The only place that gives a request its store. It also limits the requests of the caller. A
   * person needs the role `least` or a higher one.
   */
  const allow = (types: Caller["type"][], least: Role = "viewer", limit = limitRequests) =>
    createMiddleware<{ Variables: { caller: Caller } }>(async (c, next) => {
      const inAddress = c.req.query("key");
      // Only a page of a storefront needs a key in the address.
      const token = bearerTokenOf(c) ?? (types.includes("public") ? inAddress : undefined) ?? "";
      // Only an answer for a public key is for shoppers. All others are for merchants.
      if (!token.startsWith("pk_")) c.header("Cache-Control", "no-store");
      if (inAddress?.startsWith("sk_")) {
        const error = "Send a secret key only in the Authorization header. Replace this key";
        return c.json({ error }, 401);
      }
      const client = clientOfRequest(c, trustedProxies);
      let caller: Caller | undefined;
      try {
        caller = await findCaller(c, token, types, client);
      } catch (error) {
        if (error instanceof WrongKeysError)
          return refuseRate(c, error.waitS, "Too many wrong keys");
        if (error instanceof HTTPException) throw error;
        return databaseFailed(c, error);
      }
      if (!caller) return c.json({ error: "The key is not valid" }, 401);

      // The server of a merchant has one address and searches for many shoppers.
      const shopper = caller.type === "public" ? client : undefined;
      const waitS = limit(shopper === undefined ? caller.id : `${caller.id} ${shopper}`);
      if (waitS > 0) return refuseRate(c, waitS, "Too many requests");
      if (caller.hasLeft) return refuseAfterRemoval(c);
      if (!types.includes(caller.type)) {
        return c.json({ error: `A ${caller.type} key cannot use this endpoint` }, 403);
      }
      if (caller.role && !hasRole(caller.role, least)) return refuseRole(c, least);
      const hasBody = ["POST", "PUT"].includes(c.req.method);
      // Shoppers have their own memory, so they cannot stop the work of a merchant.
      const body =
        hasBody &&
        (await readBody(c, caller.type === "public" ? shopperBodies : merchantBodies, {
          owner: caller.storeId,
          maxSize: MAX_BODY_BYTES.get(c.req.path) ?? MAX_SMALL_BODY_BYTES,
        }));
      if (body && "refusal" in body) return body.refusal;
      try {
        // A client can hold the body until an owner deletes the key or changes the role, until the
        // person signs out, or until the merchant removes the app. Thus the last check comes after the
        // full body.
        // The cache keeps a deleted key for some seconds. The key can then only search as a shopper.
        // A request that is open during a stop gets the stop too.
        const isPrivate = !types.includes("public") || c.req.query("rules") !== undefined;
        try {
          if (caller.type === "secret" && isPrivate) {
            const now = await keys.findOwner(token);
            if (!now) return c.json({ error: "The key is not valid" }, 401);
            if (now.hasLeft) return refuseAfterRemoval(c);
            caller = now;
          }
          if (caller.role && hasBody) {
            const now = await findCaller(c, token, types, client);
            if (!now?.role) return c.json({ error: "The key is not valid" }, 401);
            if (now.hasLeft) return refuseAfterRemoval(c);
            if (!hasRole(now.role, least)) return refuseRole(c, least);
          }
        } catch (error) {
          return databaseFailed(c, error);
        }
        c.set("caller", { ...caller, shopper });
        return await next();
      } finally {
        if (body) body.end();
      }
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
  const personSecurity = logins.map(({ scheme }) => ({ [scheme]: [] }));
  /** For the endpoints that only a person or a server of the merchant can use. */
  const forMerchants = (least: Role) => ({
    security: [{ apiKey: [] }, ...personSecurity],
    middleware: allow(["secret", "person"], least),
  });
  const merchantRefusals = { 403: notPermitted, ...refusals };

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
  app.use(
    "/v1/events",
    cors({
      origin: "*",
      allowMethods: ["POST"],
      allowHeaders: ["Authorization", "Content-Type"],
      exposeHeaders: ["Retry-After"],
      maxAge: 86_400,
    }),
  );

  /** Many previews at the same time prepare a new draft one time. */
  const readDraftRules = shareReads(async (storeId: StoreId) => {
    try {
      const draft = await readRules(storeId, "draft", drafts.get(storeId));
      if (draft) keep(drafts, storeId, draft, MAX_DRAFTS);
      return draft;
    } catch (error) {
      const { code, message } = error as Error & { code?: string };
      throw new CheckError(code ?? message, { cause: error });
    }
  });

  /** Gives undefined when the store has no market for the country. */
  async function marketOf(storeId: StoreId, { country, market }: Place) {
    if (country === undefined) return market;
    const markets = await findMarkets(storeId);
    return markets?.byCountry.get(country) ?? markets?.fallback;
  }

  /** What the search of a shopper needs from the store. */
  interface Visit {
    market: string;
    rules: ActiveRules | undefined;
    /** The time of the rules, in milliseconds since 1970. */
    at: number;
    inTurn: InTurn;
  }
  /** Gives rules that nobody saved. */
  type Unsaved = () => Promise<ActiveRules>;
  /** The rules are the published ones, the draft, or some that nobody saved. */
  type Wanted = Place & { rules?: "draft" | Unsaved | undefined; at?: string | undefined };

  function searchFailed(c: Context, storeId: StoreId, error: unknown) {
    if (error instanceof NoTurnError) return refuseTurn(c, error.isOwnFault, "searches");
    if (!(error instanceof SearchEngineError)) throw error;
    logFailure(`A search of store ${storeId} failed: ${error.code}`);
    return unavailable(c);
  }

  /** Gives the products, or the reason that there are none. */
  async function answer<T extends object>(
    c: Context,
    { storeId, shopper: client, type }: Caller,
    { rules: wanted, at, ...place }: Wanted,
    find: (visit: Visit) => Promise<T>,
  ) {
    if (wanted && type === "public") {
      return c.json({ error: "rules: Only a secret key can use this parameter" }, 403);
    }
    try {
      const readWanted =
        wanted === "draft"
          ? () => readDraftRules(storeId)
          : (wanted ?? (() => findPublishedRules(storeId)));
      const [market, rules] = await Promise.all([marketOf(storeId, place), readWanted()]);
      if (market === undefined) {
        return c.json({ error: "country: The store has no market for this country" }, 400);
      }
      const inTurn: InTurn = (search) => turns.take({ storeId, client }, search);
      return c.json(
        await find({ market, rules, at: at ? Date.parse(at) : Date.now(), inTurn }),
        200,
      );
    } catch (error) {
      if (error instanceof SearchRefusedError) {
        return c.json({ error: "q: The text has too many words" }, 400);
      }
      if (error instanceof CheckError) return databaseFailed(c, error);
      return searchFailed(c, storeId, error);
    }
  }
  /** One list of products, for the shoppers and for the preview of the merchant. */
  interface List {
    rulesOf: (active: ActiveRules, audience: Audience) => ActiveListRules | undefined;
    placesOf: (active: ActiveRules, market: string) => PlacesOfList;
    find: (
      query: Required<Pick<ListQuery, "market" | "filters" | "counts" | "groups">> &
        Pick<ListQuery, "rules">,
      visit: Visit,
    ) => Promise<SearchResult & { redirect?: string }>;
  }
  type PageContext = Context<{
    Variables: { caller: Caller; filters: Filter[]; counts: string[] };
  }>;

  /** Reads one page with the filters of the request. */
  async function readPage(
    { filters, counts: names }: PageContext["var"],
    { rulesOf, find }: List,
    visit: Visit,
    { countGroups }: { countGroups: boolean },
  ) {
    const { counts: named, groups } = useStoreFilters(names, visit.rules?.filters ?? []);
    const rules = visit.rules && rulesOf(visit.rules, visit);
    const query = {
      market: visit.market,
      rules,
      filters: countGroups ? filters : expandGroups(filters, groups),
      counts: named.map(({ one }) => one),
      groups: countGroups ? groups : [],
    };
    const { counts = [], ...result } = await find(query, visit);
    const counted = counts.map(({ range, ...count }, index) => ({
      filter: named[index]?.filter ?? "",
      ...count,
      ...range,
    }));
    return { rules, result: { ...result, ...(names.length > 0 && { filters: counted }) } };
  }

  /** The shopper does not wait for this, and gets the products also when it fails. */
  function markLive({ id, type, isLive }: Caller) {
    if (type !== "public" || isLive || limitLiveMarks(id) > 0) return;
    keys.markLive(id).catch((error: Error & { code?: string }) => {
      logFailure(`The server did not save the first use of key ${id}: ${error.code ?? error.name}`);
    });
  }

  /**
   * The work of the merchant with the draft is no use by a shopper. A theme cancels its request when
   * the shopper continues to write.
   */
  function countUse(
    { req, var: { caller } }: { req: { method: string; raw: Request }; var: { caller: Caller } },
    use: Use,
    rules: Wanted["rules"],
  ) {
    if (rules || req.method === "HEAD" || req.raw.signal.aborted) return;
    usage.count(caller.storeId, use);
  }

  const answerPage = (
    c: PageContext,
    { page, rules, country, market, live }: Wanted & { page: number; live?: "true" | undefined },
    use: Use,
    list: List,
  ) =>
    answer(c, c.var.caller, { rules, country, market }, async (visit) => {
      const { result } = await readPage(c.var, list, visit, { countGroups: true });
      if (live && result.total > 0) markLive(c.var.caller);
      countUse(c, use, rules);
      return { ...result, page };
    });

  /**
   * Also tells what the rules do in the list. A rule selects exact values, so the count of a filter by
   * its name has no groups. "store" gives what a shopper gets.
   */
  const answerPreview = (
    c: PageContext,
    { page, country, market, at }: Omit<Wanted, "rules"> & { page: number },
    list: List,
    unsaved?: Unsaved,
  ) =>
    answer(c, c.var.caller, { rules: unsaved ?? "draft", country, market, at }, async (visit) => {
      const countGroups = c.var.counts.includes(OF_STORE);
      const { rules, result } = await readPage(c.var, list, visit, { countGroups });
      const ids = result.products.map(({ id }) => id);
      const marks =
        rules && (await engine.markRules(c.var.caller.storeId, { ids, rules }, visit.inTurn));
      const products = result.products.map((product) => {
        const rule = marks?.get(product.id);
        return { ...product, ...(rule && { rule }) };
      });
      const places = rules?.places ?? [];
      const { own = [], otherMarkets = [] } =
        (visit.rules && list.placesOf(visit.rules, visit.market)) ?? {};
      const draft = {
        version: visit.rules?.version ?? 0,
        rules: places,
        otherTimes: own.filter((place) => !places.includes(place)),
        ...(otherMarkets.length > 0 && { otherMarkets }),
      };
      return { ...result, products, page, draft };
    });

  const searchOf = (
    { storeId }: Caller,
    { q: text, ...query }: z.infer<typeof SearchOfList>,
  ): List => ({
    rulesOf: (active, audience) =>
      text ? active.forText(text, query.locale, audience) : undefined,
    placesOf: (active, market) =>
      text ? active.placesForText(text, query.locale, market) : { own: [], otherMarkets: [] },
    async find(parts, { rules: active, inTurn }) {
      const redirect = text ? active?.redirectFor(text, query.locale) : undefined;
      const all = { ...query, text, ...parts, synonyms: active?.synonyms };
      const result = await engine.search(storeId, all, inTurn);
      return { ...result, ...(redirect && { redirect }) };
    },
  });
  const collectionOf = (
    { storeId }: Caller,
    collection: string,
    query: z.infer<typeof PageOfCollection>,
  ): List => ({
    rulesOf: (active, audience) => active.forCollection(collection, audience),
    placesOf: (active, market) => active.placesForCollection(collection, market),
    find: (parts, { inTurn }) =>
      engine.listCollection(storeId, { ...query, collection, ...parts }, inTurn),
  });

  async function waitInLine(
    c: Context<{ Variables: { caller: Caller } }>,
    line: Turns,
    tasks: string,
    next: () => Promise<void>,
  ) {
    const { storeId, id: client } = c.var.caller;
    try {
      await line.take({ storeId, client }, next);
    } catch (error) {
      if (error instanceof NoTurnError) return refuseTurn(c, error.isOwnFault, tasks);
      throw error;
    }
  }
  /** Must be behind `allow`, which reads the body. */
  const takeTurn = (turnsFor: (bytes: number) => Turns | undefined) =>
    createMiddleware<{ Variables: { caller: Caller } }>(async (c, next) => {
      // The handler tells the client about a broken body.
      const body = await c.req.arrayBuffer().catch(() => undefined);
      const line = body?.byteLength && turnsFor(body.byteLength);
      if (!line) return next();
      return waitInLine(c, line, line === largeTurns ? LARGE_REQUESTS : "requests", next);
    });
  const takeTrackingTurn = createMiddleware<{ Variables: { caller: Caller } }>((c, next) =>
    waitInLine(c, trackingTurns, "changes of the count", next),
  );
  /** The full content is in memory until the end, so many small requests also need a line. */
  const takeTurnBySize = takeTurn((bytes) => (isLarge(bytes) ? largeTurns : smallTurns));

  const security = [{ publicKey: [] }, { apiKey: [] }];
  const allowShoppers = allow(["public", "secret"]);
  /**
   * The page of the storefront then uses the products of its platform, as without an answer. A stop is the
   * same for each key. Only a key has `isStopped`, because a person prepares the search before the start.
   */
  const refuseStopped = createMiddleware<{ Variables: { caller: Caller } }>(async (c, next) => {
    if (!c.var.caller.isStopped) return next();
    c.header("Retry-After", String(RETRY_AFTER_S));
    // All shoppers can read it, so it does not tell if the merchant pays.
    return c.json({ error: "This server stopped Primrow for this store" }, 503);
  });
  const failures = {
    400: failure("A parameter is not valid"),
    403: failure("Only a secret key can search with the draft of the rules"),
    ...refusals,
  };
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
      middleware: [allowShoppers, refuseStopped, readFilters] as const,
      parameters: filterParameters,
      request: { query: SearchParameters },
      responses: onePage,
    }),
    (c) => {
      const query = c.req.valid("query");
      return answerPage(c, query, "searches", searchOf(c.var.caller, query));
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/autocomplete",
      summary: "Find products while the shopper writes",
      security,
      middleware: [allowShoppers, refuseStopped, refuseFilters] as const,
      request: { query: CompletionParameters },
      responses: {
        200: { description: "The best products", content: content(Completions) },
        ...failures,
      },
    }),
    (c) => {
      const { q: text, ...query } = c.req.valid("query");
      return answer(c, c.var.caller, query, async ({ market, rules: active, at, inTurn }) => {
        const rules = active?.forText(text, query.locale, { at, market });
        const all = { ...query, market, text, rules, synonyms: active?.synonyms };
        const products = await engine.complete(c.var.caller.storeId, all, inTurn);
        countUse(c, "suggestions", query.rules);
        return { products };
      });
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/collections/{id}/products",
      summary: "List the products of a collection",
      description: `The list is empty when the collection does not exist. ${FILTER_RULES}`,
      security,
      middleware: [allowShoppers, refuseStopped, readFilters] as const,
      parameters: filterParameters,
      request: { params: CollectionId, query: CollectionParameters },
      responses: onePage,
    }),
    (c) => {
      const query = c.req.valid("query");
      const list = collectionOf(c.var.caller, c.req.valid("param").id, query);
      return answerPage(c, query, "collections", list);
    },
  );

  app.openAPIRegistry.register("NewEvents", NewEvents);
  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/events",
      summary: "Tell what a shopper did, with the consent of the shopper",
      description: EVENTS_DESCRIPTION,
      security,
      middleware: allow(["public", "secret"], "viewer", limitEventRequests),
      request: {
        body: {
          required: true,
          // With the schema itself, the server would refuse a body with a different content type.
          content: { "application/json": { schema: { $ref: "#/components/schemas/NewEvents" } } },
        },
      },
      responses: {
        204: { description: "The server has the events" },
        400: failure("The body is not valid, or it does not tell the consent"),
        413: failure("The request is too large"),
        ...refusals,
      },
    }),
    async (c) => {
      const body = NewEvents.safeParse(await readJson(c));
      if (!body.success) return c.json({ error: problemsOf(body.error) }, 400);
      const { session, events: all, ...place } = body.data;
      const { id, storeId, shopper } = c.var.caller;
      try {
        const market = await marketOf(storeId, place);
        const markets = await findMarkets(storeId);
        const known = [...(markets?.byCountry.values() ?? []), markets?.fallback];
        if (market === undefined || !known.includes(market)) {
          return c.json({ error: "The store has no such market" }, 400);
        }
        const count = countLines(all);
        const waitS =
          (shopper === undefined
            ? limitStoreEvents(id, count)
            : limitEvents(`${id} ${shopper}`, count) ||
              limitAddressDay(`${storeId} ${siteOf(shopper)}`, count)) ||
          (await events.save(storeId, { session, market }, all));
        if (waitS > 0) {
          c.header("Retry-After", String(Math.ceil(waitS)));
          return c.json({ error: "Too many events" }, 429);
        }
        return c.body(null, 204);
      } catch (error) {
        // The cache keeps a deleted key for some seconds.
        if (error instanceof UnknownStoreError)
          return c.json({ error: "The key is not valid" }, 401);
        return databaseFailed(c, error);
      }
    },
  );

  // The shoppers never use the endpoints below, so a different site gets no answer from them.
  const PREVIEW_COUNT =
    'With "count=store", the values are those of a shopper, with the groups. Without "store", a filter that `count` names has its exact values, because a rule needs these.';
  const previewed = {
    200: { description: "One page of products", content: content(Preview) },
    400: failure("A parameter is not valid"),
    ...merchantRefusals,
  };
  const PREVIEW_STOP =
    "While the store is stopped, a secret key gets status 503, as for a search. A person who signed in still gets the products.";
  const { security: merchantSecurity, middleware: allowMerchants } = forMerchants("viewer");

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/preview/search",
      summary: "Search with the draft of the rules",
      description: `Shows what the shoppers get after the draft is published, and why. ${PREVIEW_COUNT} ${PREVIEW_STOP} ${FILTER_RULES}`,
      security: merchantSecurity,
      middleware: [allowMerchants, refuseStopped, readFilters] as const,
      parameters: filterParameters,
      request: { query: SearchPreviewParameters },
      responses: previewed,
    }),
    (c) => {
      const query = c.req.valid("query");
      return answerPreview(c, query, searchOf(c.var.caller, query));
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/preview/search",
      summary: "Search with rules that nobody saved",
      description: `Shows what the shoppers would get with only the rules of this request. Without \`filters\`, the answer uses the filters of the draft. The server does not keep the rules, and the draft stays. ${PREVIEW_STOP} ${FILTER_RULES}`,
      security: merchantSecurity,
      // Also a small set of rules needs much memory after its activation.
      middleware: [allowMerchants, refuseStopped, takeTurnBySize, readFilters] as const,
      parameters: filterParameters,
      request: {
        query: SearchPreviewParameters,
        body: { content: content(UnsavedRules), required: true },
      },
      responses: {
        ...previewed,
        413: failure("The request is too large"),
        415: failure("The content type is not application/json"),
      },
    }),
    (c) => {
      const query = c.req.valid("query");
      const { filters, ...rules } = c.req.valid("json");
      const { caller } = c.var;
      return answerPreview(c, query, searchOf(caller, query), async () => {
        const ofStore = filters ?? (await readDraftRules(caller.storeId))?.filters;
        return activate(0, { ...rules, filters: ofStore });
      });
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/preview/collections/{id}/products",
      summary: "List the products of a collection with the draft of the rules",
      description: `Shows what the shoppers get after the draft is published, and why. ${PREVIEW_COUNT} ${PREVIEW_STOP} ${FILTER_RULES}`,
      security: merchantSecurity,
      middleware: [allowMerchants, refuseStopped, readFilters] as const,
      parameters: filterParameters,
      request: { params: CollectionId, query: CollectionPreviewParameters },
      responses: previewed,
    }),
    (c) => {
      const query = c.req.valid("query");
      return answerPreview(c, query, collectionOf(c.var.caller, c.req.valid("param").id, query));
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/store",
      summary: "Read the language, the markets and the stop of the store",
      ...forMerchants("viewer"),
      responses: {
        200: { description: "The store", content: content(StoreAnswer) },
        ...merchantRefusals,
      },
    }),
    async (c) => {
      const { storeId } = c.var.caller;
      try {
        const store = catalog.forStore(storeId);
        const [locale, isStopped, list] = await Promise.all([
          store.readDefaultLocale(),
          store.isStopped(),
          markets.list(storeId),
        ]);
        // The store went away after the check of the key.
        if (locale === undefined) return c.json({ error: "The key is not valid" }, 401);
        return c.json({ locale, isStopped, markets: list }, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/collections",
      summary: "Find the collections of the store",
      ...forMerchants("viewer"),
      request: { query: FindCollections },
      responses: {
        200: { description: "One page, in the order of the titles", content: content(Collections) },
        400: failure("A parameter is not valid"),
        ...merchantRefusals,
      },
    }),
    async (c) => {
      const { q: text, id: ids, page, limit } = c.req.valid("query");
      try {
        const store = catalog.forStore(c.var.caller.storeId);
        return c.json({ ...(await store.findCollections({ text, ids, page, limit })), page }, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/products",
      summary: "Read the names of some products",
      description:
        "For the products of a rule, because a draft of a product is in no search. The answer has the order of the request, and no entry for a product that does not exist.",
      ...forMerchants("viewer"),
      request: { query: ProductIds },
      responses: {
        200: { description: "The products", content: content(NamedProducts) },
        400: failure("A parameter is not valid"),
        ...merchantRefusals,
      },
    }),
    async (c) => {
      try {
        const store = catalog.forStore(c.var.caller.storeId);
        return c.json({ products: await store.nameProducts(c.req.valid("query").id) }, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/filters/available",
      summary: "List the filters that the storefront can have",
      description:
        "The options and the metafields come from the products in the index, also from those that shoppers cannot see. A metafield stays in the list until the next new index. The values of a filter are in the preview with `count`.",
      ...forMerchants("viewer"),
      responses: {
        200: { description: "The names of the filters", content: content(AvailableFilters) },
        ...merchantRefusals,
      },
    }),
    async (c) => {
      const { storeId, shopper: client } = c.var.caller;
      try {
        const { filters, ...partial } = await engine.listFilters(storeId, (search) =>
          turns.take({ storeId, client }, search),
        );
        const named = filters.map(({ by, name }) => `${by}.${name}`);
        const all = [...FIXED_FILTERS, ...named].map((name) => ({ name }));
        // A name can be too long for a filter of the store.
        const possible = all.filter((filter) => OneStoreFilter.safeParse(filter).success);
        return c.json({ filters: possible, ...partial }, 200);
      } catch (error) {
        return searchFailed(c, storeId, error);
      }
    },
  );

  const bodyRefusals = {
    400: failure("The request is not valid. The old rules stay"),
    409: failure("The draft now has a different version. Read it again"),
    413: failure("The request is too large"),
    415: failure("The content type is not application/json"),
  };
  const authorOf = ({ type, id }: Caller): Author => ({
    type: type === "person" ? "person" : "key",
    id,
  });
  /** Gives the answer for each error of a change of the rules. */
  function saveFailed(c: Context, error: unknown) {
    if (error instanceof StaleVersionError) return c.json({ error: error.message }, 409);
    // The store went away after the check of the key.
    if (error instanceof UnknownStoreError) return c.json({ error: "The key is not valid" }, 401);
    return databaseFailed(c, error);
  }

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/rules/draft",
      summary: "Read the rules that the merchant saved last",
      ...forMerchants("viewer"),
      responses: {
        200: { description: "The draft", content: content(Draft) },
        ...merchantRefusals,
      },
    }),
    async (c) => {
      try {
        return c.json(await ruleSets.readDraft(c.var.caller.storeId), 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/rules/draft",
      summary: "Replace the draft of the rules",
      description: `The shoppers do not see a draft. Use "rules=draft" and a secret key to search with it. Without \`filters\`, the filters of the last version stay, and an empty list removes them. Without \`synonyms\` or \`redirects\`, the draft has none. The filters can have 200 kB, and all other parts together 1 MB. ${RULES_DESCRIPTION}`,
      security: merchantSecurity,
      middleware: [allow(["secret", "person"], "editor"), takeTurnBySize] as const,
      request: { body: { content: content(NewDraft), required: true } },
      responses: {
        200: { description: "The new draft", content: content(Draft) },
        ...bodyRefusals,
        ...merchantRefusals,
      },
    }),
    async (c) => {
      const { basedOn, ...rules } = c.req.valid("json");
      const { filters, ...others } = rules;
      const { byteLength } = await c.req.arrayBuffer();
      // Without this, rules of 1.2 MB and the filters that stay would be too large to send back.
      if (byteLength > MAX_RULES_BYTES && (!filters || sizeOf(others) > MAX_RULES_BYTES)) {
        return c.json({ error: "The rules, synonyms and redirects can have 1 MB at most" }, 413);
      }
      try {
        const { caller } = c.var;
        const options = { by: authorOf(caller), basedOn };
        return c.json(await ruleSets.saveDraft(caller.storeId, rules, options), 200);
      } catch (error) {
        return saveFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/rules/draft/check",
      summary: "Examine new synonyms and redirects",
      description:
        "Tells for each entry if you can add it to the lists of the draft. The server does not keep the entries, and the draft stays. The answer has the order of the request.",
      security: merchantSecurity,
      // Also one entry needs the full draft in memory. Many of them together stopped the server.
      middleware: [allowMerchants, takeTurn(() => largeTurns)] as const,
      request: { body: { content: content(NewEntries), required: true } },
      responses: {
        200: {
          description: "What the draft does with each entry",
          content: content(
            z
              .object({
                version: versionNumber.openapi({ description: "The version of the draft" }),
                synonyms: z.array(Verdict),
                redirects: z.array(Verdict),
              })
              .openapi("EntryVerdicts"),
          ),
        },
        400: failure("The request is not valid"),
        413: bodyRefusals[413],
        415: bodyRefusals[415],
        ...merchantRefusals,
      },
    }),
    async (c) => {
      const { synonyms = [], redirects = [] } = c.req.valid("json");
      try {
        const draft = await ruleSets.readDraft(c.var.caller.storeId);
        const answer = {
          version: draft.version,
          synonyms: await judgeSynonyms(draft.synonyms ?? [], synonyms),
          redirects: await judgeRedirects(draft.redirects ?? [], redirects),
        };
        return c.json(answer, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/rules/publish",
      summary: "Give the draft to the shoppers",
      description: "The change is visible after 10 seconds at most.",
      ...forMerchants("editor"),
      request: {
        body: {
          content: content(
            z
              .strictObject({
                version: versionNumber.openapi({ description: "The version of the draft" }),
              })
              .openapi("RulesToPublish"),
          ),
          required: true,
        },
      },
      responses: {
        200: { description: "The published version", content: content(Published) },
        ...bodyRefusals,
        ...merchantRefusals,
      },
    }),
    async (c) => {
      try {
        const { version } = c.req.valid("json");
        const { caller } = c.var;
        const published = await ruleSets.publish(caller.storeId, version, authorOf(caller));
        return c.json(toPublishedAnswer(published), 200);
      } catch (error) {
        return saveFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/reports/searches",
      summary: "Read what the shoppers search, and what each search brings",
      description: REPORT_DESCRIPTION,
      ...forMerchants("viewer"),
      request: { query: ReportParameters },
      responses: {
        200: { description: "The numbers of the days", content: content(Report) },
        400: failure("A parameter is not valid"),
        ...merchantRefusals,
      },
    }),
    async (c) => {
      const options = c.req.valid("query");
      try {
        const report = await reports.read(c.var.caller.storeId, options);
        return c.json({ from: options.from, to: options.to, ...toReportAnswer(report) }, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/usage",
      summary: "Read how much the store uses Primrow",
      description: USAGE_DESCRIPTION,
      ...forMerchants("viewer"),
      responses: {
        200: { description: "The numbers of the last 12 months", content: content(StoreUsage) },
        ...merchantRefusals,
      },
    }),
    async (c) => {
      try {
        return c.json(await usage.read(c.var.caller.storeId), 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/billing",
      summary: "Read the plan that the merchant pays for in the shop platform",
      description: BILLING_DESCRIPTION,
      ...forMerchants("viewer"),
      responses: {
        200: { description: "The last known state", content: content(BillingAnswer) },
        ...merchantRefusals,
      },
    }),
    async (c) => {
      if (!billing) return c.json({ state: "off" as const }, 200);
      try {
        return c.json(await billing.read(c.var.caller.storeId), 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/rules/versions",
      summary: "List the published versions of the rules",
      ...forMerchants("viewer"),
      responses: {
        200: {
          description: `The version that the shoppers have is first. The server keeps the last ${MAX_VERSIONS}`,
          content: content(z.object({ versions: z.array(Published) })),
        },
        ...merchantRefusals,
      },
    }),
    async (c) => {
      try {
        const versions = await ruleSets.listVersions(c.var.caller.storeId);
        return c.json({ versions: versions.map(toPublishedAnswer) }, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/rules/versions/{version}",
      summary: "Read a published version of the rules",
      ...forMerchants("viewer"),
      request: { params: z.object({ version: z.coerce.number().pipe(versionNumber) }) },
      responses: {
        200: {
          description: "The version and its rules",
          content: content(Published.extend(ruleSetShape).openapi("PublishedRulesWithContent")),
        },
        400: failure("The version is not a number"),
        404: failure("The store has no published version with this number"),
        ...merchantRefusals,
      },
    }),
    async (c) => {
      try {
        const { version } = c.req.valid("param");
        const found = await ruleSets.readVersion(c.var.caller.storeId, version);
        return found
          ? c.json(toPublishedAnswer(found), 200)
          : c.json({ error: "The store has no published version with this number" }, 404);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/rules/versions/{version}/restore",
      summary: "Bring an old version of the rules back",
      description:
        "The shoppers get the rules of this version after 10 seconds at most. They become a new version, and the history stays.",
      ...forMerchants("editor"),
      request: {
        params: z.object({ version: z.coerce.number().pipe(versionNumber) }),
        body: {
          content: content(
            z
              .strictObject({
                basedOn: versionNumber.optional().openapi({
                  description:
                    "The version of the draft that you saw. It is necessary when the draft has changes that nobody published, because this request removes them",
                }),
                replaces: versionNumber.optional().openapi({
                  description:
                    "The version that shoppers had when you decided. When a different person published after that, the status is 409",
                }),
              })
              .openapi("RulesToRestore"),
          ),
          required: true,
        },
      },
      responses: {
        200: { description: "The new version", content: content(Published) },
        404: failure("The store has no published version with this number"),
        ...bodyRefusals,
        409: failure(
          "The draft has changes that nobody published, it now has a different version than `basedOn`, or shoppers have a different version than `replaces`",
        ),
        ...merchantRefusals,
      },
    }),
    async (c) => {
      const { caller } = c.var;
      const { version } = c.req.valid("param");
      try {
        const options = { by: authorOf(caller), ...c.req.valid("json") };
        const restored = await ruleSets.restore(caller.storeId, version, options);
        return restored
          ? c.json(toPublishedAnswer(restored), 200)
          : c.json({ error: "The store has no published version with this number" }, 404);
      } catch (error) {
        return saveFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/keys",
      summary: "List the API keys of the store",
      ...forMerchants("viewer"),
      responses: {
        200: {
          description: "All keys. The oldest one is first",
          content: content(z.object({ keys: z.array(Key) })),
        },
        ...merchantRefusals,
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

  const noEncryptionKey = (c: Context) =>
    c.json({ error: "This server has no ENCRYPTION_KEY, so it has no webhooks" }, 503);

  const noPlatform = (c: Context) =>
    c.json({ error: "This server has no connection to a shop platform" }, 501);
  const platformRefusals = {
    501: failure("This server has no connection to a shop platform"),
    ...merchantRefusals,
  };
  const orderParameters = z.object({ id: wellFormed(200) });
  const noOrder = failure("The store has no such collection, or it has no order from Primrow");

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/collection-orders",
      summary: "List the collections whose order in the shop comes from Primrow",
      ...forMerchants("viewer"),
      responses: {
        200: { description: "The collections and their state", content: content(KeptOrders) },
        ...platformRefusals,
      },
    }),
    async (c) => {
      if (!collectionOrders) return noPlatform(c);
      try {
        return c.json(await collectionOrders.read(c.var.caller.storeId), 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/collection-orders/{id}",
      summary: "Give a collection in the shop the order of the published rules",
      description:
        "The pages of the shop then have the pinned, boosted and buried products at their places. A hidden product is last, because the shop has no function to hide it in one collection. The server saves the order of the merchant first. It continues to write each new order, usually less than a minute after a change.",
      ...forMerchants("editor"),
      request: { params: orderParameters },
      responses: {
        204: { description: "The server writes the order soon" },
        400: failure("A parameter is not valid"),
        404: noOrder,
        409: failure("The app has no permission to change collections, or too many have an order"),
        ...platformRefusals,
      },
    }),
    async (c) => {
      if (!collectionOrders) return noPlatform(c);
      const { storeId } = c.var.caller;
      const { id } = c.req.valid("param");
      try {
        const store = catalog.forStore(storeId);
        const { total } = await store.findCollections({ ids: [id], page: 1, limit: 1 });
        if (total === 0) return c.json({ error: "The store has no such collection" }, 404);
        const result = await collectionOrders.start(storeId, id);
        if (result === "started") return c.body(null, 204);
        const error =
          result === "too_many"
            ? "Too many collections have an order from Primrow. Turn one off first"
            : `The app has no permission to change collections. Give it in the app. ${TWO_APPS}`;
        return c.json({ error }, 409);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/collection-orders/{id}",
      summary: "Give a collection in the shop the order of the merchant again",
      description:
        "Do this before you uninstall the app. After that, Primrow has no access and the last order stays in the shop.",
      ...forMerchants("editor"),
      request: { params: orderParameters },
      responses: {
        204: { description: "The server restores the order soon" },
        400: failure("A parameter is not valid"),
        404: noOrder,
        ...platformRefusals,
      },
    }),
    async (c) => {
      if (!collectionOrders) return noPlatform(c);
      try {
        return (await collectionOrders.stop(c.var.caller.storeId, c.req.valid("param").id))
          ? c.body(null, 204)
          : c.json({ error: "The collection has no order from Primrow" }, 404);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  const NO_TRACKING =
    "This server has no connection to a shop platform, or it does not know its public address";
  const trackingRefusals = {
    ...platformRefusals,
    501: failure(NO_TRACKING),
    502: failure("The shop platform does not answer"),
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/order-tracking",
      summary: "Tell if the shop sends the cart and the orders of the shoppers",
      ...forMerchants("viewer"),
      responses: {
        200: { description: "The present state", content: content(Tracking) },
        ...trackingRefusals,
      },
    }),
    async (c) => {
      if (!orderTracking) return c.json({ error: NO_TRACKING }, 501);
      return c.json({ state: await orderTracking.read(c.var.caller.storeId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/order-tracking",
      summary: "Count the cart and the orders of the shoppers who permit the analytics",
      description:
        "The merchant must first give the app the permission in the admin of the shop. The report about the searches then has the cart, the orders and the revenue.",
      security: merchantSecurity,
      middleware: [allow(["secret", "person"], "editor"), takeTrackingTurn] as const,
      responses: {
        200: { description: "The new state", content: content(Tracking) },
        409: failure("The app has no permission to read the events of the shoppers"),
        ...trackingRefusals,
      },
    }),
    async (c) => {
      if (!orderTracking) return c.json({ error: NO_TRACKING }, 501);
      const state = await orderTracking.start(c.var.caller.storeId);
      if (state !== "off") return c.json({ state }, 200);
      const error = `The app has no permission to read the cart and the orders. Give it in the app. ${TWO_APPS}`;
      return c.json({ error }, 409);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/order-tracking",
      summary: "Stop to count the cart and the orders",
      description: "The app also gives its permission back. The present numbers stay.",
      security: merchantSecurity,
      middleware: [allow(["secret", "person"], "editor"), takeTrackingTurn] as const,
      responses: {
        204: { description: "The shop sends nothing more" },
        409: failure(
          "The server has no access to one app of the shop, which possibly still counts",
        ),
        ...trackingRefusals,
      },
    }),
    async (c) => {
      if (!orderTracking) return c.json({ error: NO_TRACKING }, 501);
      if (await orderTracking.stop(c.var.caller.storeId)) return c.body(null, 204);
      const error =
        "Primrow has no access to one app of this store, and that app possibly still counts. In the Shopify admin, open the Primrow app that you use, and remove each other one.";
      return c.json({ error }, 409);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/webhooks",
      summary: "List the webhooks of the store",
      description: "Only for an owner, because an address can contain a secret.",
      ...forMerchants("owner"),
      responses: {
        200: {
          description: "All webhooks. The oldest one is first",
          content: content(z.object({ webhooks: z.array(WebhookAnswer) })),
        },
        ...merchantRefusals,
      },
    }),
    async (c) => {
      if (!webhooks) return noEncryptionKey(c);
      try {
        const all = await webhooks.list(c.var.caller.storeId);
        return c.json({ webhooks: all.map(toWebhookAnswer) }, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/webhooks",
      summary: "Send a message for each publication of the rules to an address",
      description:
        "The messages have the format of standardwebhooks.com. The server cannot show the secret again, so save it immediately.",
      ...forMerchants("owner"),
      request: {
        body: {
          content: content(
            z
              .strictObject({
                url: z.string().openapi({ example: "https://shop.example.com/primrow" }),
              })
              .openapi("WebhookAddress"),
          ),
          required: true,
        },
      },
      responses: {
        201: { description: "The new webhook", content: content(NewWebhook) },
        400: failure("The server cannot send a message to this address"),
        409: failure("The store has too many webhooks. Delete one first"),
        413: failure("The request is too large"),
        415: failure("The content type is not application/json"),
        ...merchantRefusals,
      },
    }),
    async (c) => {
      if (!webhooks) return noEncryptionKey(c);
      const { url } = c.req.valid("json");
      const reason = refuseWebhookUrl(url, webhooksToPrivate);
      if (reason) return c.json({ error: `url: ${reason}` }, 400);
      try {
        const { caller } = c.var;
        const madeBy =
          caller.type === "person" ? { person: loginOf(caller) } : { keyId: caller.id };
        const webhook = await webhooks.create(caller.storeId, url, madeBy);
        return c.json(toWebhookAnswer(webhook), 201);
      } catch (error) {
        if (error instanceof NotOwnerError) return refuseRole(c, "owner");
        if (error instanceof WebhookLimitError) return c.json({ error: error.message }, 409);
        // The store or the key went away after the check.
        if (error instanceof UnknownStoreError) {
          return c.json({ error: "The key is not valid" }, 401);
        }
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/webhooks/{id}",
      summary: "Delete a webhook",
      description: "The messages that wait go away too.",
      ...forMerchants("owner"),
      request: { params: z.object({ id: z.string() }) },
      responses: {
        204: { description: "The webhook is deleted" },
        404: failure("The store has no webhook with this ID"),
        ...merchantRefusals,
      },
    }),
    async (c) => {
      if (!webhooks) return noEncryptionKey(c);
      try {
        return (await webhooks.remove(c.var.caller.storeId, c.req.valid("param").id))
          ? c.body(null, 204)
          : c.json({ error: "The store has no webhook with this ID" }, 404);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  // Without a login, no person can come. A key belongs to a server, and it must not read the
  // names of people or give a person more rights. It also must not make or delete keys: a person who
  // left can still have a key, and could make new ones faster than an owner deletes them.
  if (logins.length === 0) return;
  const forPeople = (least: Role) => ({
    security: personSecurity,
    middleware: allow(["person"], least),
  });
  const peopleRefusals = {
    ...refusals,
    403: failure("A key cannot use this endpoint, or the role of the person does not permit it"),
  };

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/keys",
      summary: "Make a new API key",
      description: "The server cannot show a secret key again, so save it immediately.",
      ...forPeople("owner"),
      request: { body: { content: content(NewKey), required: true } },
      responses: {
        201: { description: "The new key", content: content(Key.required({ key: true })) },
        400: failure("The request is not valid"),
        409: failure("The store has too many keys. Delete one first"),
        413: failure("The request is too large"),
        415: failure("The content type is not application/json"),
        ...peopleRefusals,
      },
    }),
    async (c) => {
      try {
        const madeBy = loginOf(c.var.caller);
        const key = await keys.create(c.var.caller.storeId, { ...c.req.valid("json"), madeBy });
        return c.json(toKeyAnswer(key), 201);
      } catch (error) {
        if (error instanceof KeyLimitError) return c.json({ error: error.message }, 409);
        if (error instanceof NotOwnerError) return refuseRole(c, "owner");
        // The store went away after the check.
        if (error instanceof UnknownStoreError) {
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
      ...forPeople("owner"),
      request: { params: z.object({ id: z.string() }) },
      responses: {
        204: { description: "The key is deleted" },
        404: failure("The store has no key with this ID"),
        ...peopleRefusals,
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

  /** Gives the answer for each error of a change of the people. */
  function peopleFailed(c: Context, error: unknown) {
    if (error instanceof NotOwnerError) return refuseRole(c, "owner");
    if (error instanceof PeopleConflictError) return c.json({ error: error.message }, 409);
    // The store went away after the check of the person.
    if (error instanceof UnknownStoreError) return c.json({ error: "The key is not valid" }, 401);
    return databaseFailed(c, error);
  }

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/people",
      summary: "List the people who can change the store",
      ...forPeople("viewer"),
      responses: {
        200: {
          description: "The person who came first is first",
          content: content(z.object({ people: z.array(PersonAnswer) })),
        },
        ...peopleRefusals,
      },
    }),
    async (c) => {
      const { id, storeId } = c.var.caller;
      try {
        const all = await people.list(storeId);
        return c.json({ people: all.map((each) => ({ ...each, isYou: each.id === id })) }, 200);
      } catch (error) {
        return databaseFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/v1/people/{id}",
      summary: "Change the role of a person, or permit the sign-in without the platform",
      description:
        "The change operates immediately. No platform tells Primrow when a person leaves the merchant, so an owner must also stop the sign-in of this person.",
      ...forPeople("owner"),
      request: {
        params: z.object({ id: z.string() }),
        body: {
          content: content(
            z
              .strictObject({ role: RoleName.optional(), signIn: z.boolean().optional() })
              .refine((changes) => Object.keys(changes).length > 0, "Send a role or signIn")
              .openapi("PersonChanges", {
                description:
                  "Send only what changes. An absent value stays as it is, also when a different owner changed it",
              }),
          ),
          required: true,
        },
      },
      responses: {
        200: { description: "The person", content: content(PersonAnswer) },
        400: failure("The request is not valid. The old role stays"),
        404: failure("The store has no person with this ID"),
        409: failure(
          "The person is the last owner who was not invited, has no verified email address for the sign-in, or too many people would lead to the access of the person",
        ),
        413: failure("The request is too large"),
        415: failure("The content type is not application/json"),
        ...peopleRefusals,
      },
    }),
    async (c) => {
      const { id, storeId } = c.var.caller;
      try {
        const changes = c.req.valid("json");
        const person = await people.change(
          storeId,
          c.req.valid("param").id,
          changes,
          loginOf(c.var.caller),
        );
        return person
          ? c.json({ ...person, isYou: person.id === id }, 200)
          : c.json({ error: "The store has no person with this ID" }, 404);
      } catch (error) {
        return peopleFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/people",
      summary: "Permit the sign-in of an email address",
      description:
        "The server sends no email. Tell the person to sign in at the address of this server.",
      ...forPeople("owner"),
      request: {
        body: {
          content: content(
            z.strictObject({ email: z.email().max(254), role: RoleName }).openapi("Invitation"),
          ),
          required: true,
        },
      },
      responses: {
        201: { description: "The person", content: content(PersonAnswer) },
        400: failure("The request is not valid"),
        409: failure(
          "The address is already in the list, the list is full, or too many people led to the access of the person who asks",
        ),
        413: failure("The request is too large"),
        415: failure("The content type is not application/json"),
        ...peopleRefusals,
      },
    }),
    async (c) => {
      const { storeId } = c.var.caller;
      try {
        const person = await people.invite(storeId, c.req.valid("json"), loginOf(c.var.caller));
        return c.json({ ...person, isYou: false }, 201);
      } catch (error) {
        return peopleFailed(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/people/{id}",
      summary: "Remove a person who was invited",
      ...forPeople("owner"),
      request: { params: z.object({ id: z.string() }) },
      responses: {
        204: { description: "The person has no access now" },
        404: failure("The store has no person with this ID"),
        409: failure("The person comes from the platform. Remove the person there"),
        ...peopleRefusals,
      },
    }),
    async (c) => {
      const { storeId } = c.var.caller;
      try {
        return (await people.remove(storeId, c.req.valid("param").id, loginOf(c.var.caller)))
          ? c.body(null, 204)
          : c.json({ error: "The store has no person with this ID" }, 404);
      } catch (error) {
        return peopleFailed(c, error);
      }
    },
  );
}
