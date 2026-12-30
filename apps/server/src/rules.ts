import { z } from "@hono/zod-openapi";
import type {
  Redirect,
  Rule,
  RuleProducts,
  RuleSet,
  StoreFilter,
  SynonymTexts,
} from "@primrow/core";
import {
  countTextParts,
  createSynonyms,
  hasWord,
  type ListRules,
  languageOf,
  type RuleTarget,
  type Synonyms,
  textKey,
  textKeys,
} from "@primrow/search";
import { allStoreFilters, newStoreFilters, toCountable } from "./filters.ts";
import { isUnique, storable, wellFormed } from "./http.ts";
import { pause } from "./pause.ts";

const MAX_RULES = 1000;
/** A list uses all of its rules in one search, and the engine has a limit for the size of a search. */
const MAX_RULES_OF_LIST = 5;
const MAX_LISTS = 50;
const MAX_PINNED = 50;
const MAX_MARKETS = 50;
/** All IDs and filter values of one rule, without the pinned products. */
const MAX_SELECTED = 500;
/** The engine refuses a search with more than 1,024 parts, and each of these is one part. */
const MAX_TARGETS = 50;
/**
 * The engine reads the products of all these collections in each search of the list, also those that
 * the shopper does not find. Each collection can be large, so this is less than `MAX_SELECTED`.
 */
const MAX_TARGET_COLLECTIONS = 50;
/** A rule selects the products of these collections. A list has no such filter. */
const IN_COLLECTION = "collection";

/** Of one text. Each of them makes a search larger. */
const MAX_SYNONYMS = 10;
const MAX_SYNONYM_WORDS = 5;
/** Without this limit, one text such as "a-b-c-..." uses the space of all synonyms in a search. */
const MAX_SYNONYM_PARTS = 10;

const MAX_ID_LENGTH = 200;
const productId = wellFormed(MAX_ID_LENGTH).openapi({
  description: "The ID of a product",
  example: "gid://shopify/Product/1",
});

/** The database must also accept it, so that the admin can ask for the title. */
const collectionId = storable(MAX_ID_LENGTH);
const isCollectionId = (id: string) => collectionId.safeParse(id).success;

/** Gives undefined for a filter that a rule cannot have, because it has no exact values. */
function toTarget({
  filter,
  values,
}: {
  filter: string;
  values: string[];
}): RuleTarget | undefined {
  if (filter === IN_COLLECTION) return { by: "collection", values };
  const one = toCountable(filter);
  if (one?.by === "available") {
    const [value] = values;
    const isValid = values.length === 1 && (value === "true" || value === "false");
    return isValid ? { by: one.by, value: value === "true" } : undefined;
  }
  return one && one.by !== "price" && one.by !== "number"
    ? ({ ...one, values } as RuleTarget)
    : undefined;
}

const Products = z
  .union([
    z.strictObject({ products: z.array(productId).min(1).max(MAX_SELECTED) }),
    z
      .strictObject({
        filter: wellFormed(300).openapi({
          description:
            'vendor, type, tag, available, option.<name>, metafield.<key> or collection. With "collection", the values are the IDs of collections, and the part selects their products. The `collections` of a rule are different: they tell where the rule operates',
          example: "tag",
        }),
        values: z
          .array(wellFormed(1000))
          .min(1)
          .max(MAX_SELECTED)
          .openapi({
            description:
              'The exact values, in the default language of the store. A product needs one of them. For "available", one value: "true" or "false". A collection that does not exist has no products, and gives no error',
            example: ["new"],
          }),
      })
      .refine((target) => toTarget(target) !== undefined, "A rule cannot use this filter")
      .refine(
        ({ filter, values }) => filter !== IN_COLLECTION || values.every(isCollectionId),
        "A value is not the ID of a collection",
      ),
  ])
  .openapi("RuleProducts");
const collectionsOf = (target: RuleProducts) =>
  "filter" in target && target.filter === IN_COLLECTION ? target.values : [];
const actions = (description: string) =>
  z.array(Products).max(MAX_TARGETS).optional().openapi({ description });
const sizeOf = (target: RuleProducts) =>
  "products" in target ? target.products.length : target.values.length;

const queriesSchema = z
  .array(wellFormed(200).refine((text) => text.trim() !== "", "The text is empty"))
  .max(MAX_LISTS, `Write ${MAX_LISTS} texts at most`);

const timeError = 'Write a date and a time with a time zone, such as "2027-11-26T09:00:00Z"';
export const dateTime = z.iso.datetime({ offset: true, error: timeError }).max(40, timeError);

type Times = Pick<Rule, "startsAt" | "endsAt">;
const startOf = ({ startsAt }: Times) => (startsAt ? Date.parse(startsAt) : -Infinity);
const endOf = ({ endsAt }: Times) => (endsAt ? Date.parse(endsAt) : Infinity);

const OneRule = z
  .strictObject({
    name: wellFormed(200).optional().openapi({ description: "Only for you", example: "Summer" }),
    queries: queriesSchema.optional().openapi({
      description:
        "The rule operates when a shopper searches for one of these texts. Capital letters, accents, spaces, signs, hyphens and a plural in English or German make no difference. A different word does",
      example: ["shirt", "linen shirt"],
    }),
    collections: z
      .array(wellFormed(MAX_ID_LENGTH))
      .max(MAX_LISTS)
      .optional()
      .openapi({
        description: "The rule operates in these collections",
        example: ["gid://shopify/Collection/1"],
      }),
    pin: z
      .array(productId)
      .max(MAX_PINNED)
      .refine(isUnique, "A product is in the list two times")
      .optional()
      .openapi({
        description:
          "The first products, in this order. In a search, they do not need the words of the shopper. They always need the market and the filters of the shopper, and the collection",
      }),
    hide: actions("These products are not in the list"),
    boost: actions("These products are before the normal products"),
    bury: actions("These products are after the normal products"),
    markets: z
      .array(wellFormed(MAX_ID_LENGTH).min(1))
      .min(1)
      .max(MAX_MARKETS)
      .refine(isUnique, "A market is in the list two times")
      .optional()
      .openapi({
        description:
          "The rule operates only for the shoppers of these markets. Without it, it operates in all markets. `GET /v1/store` gives the IDs. A market that does not exist has no shoppers, and gives no error",
        example: ["gid://shopify/Market/1"],
      }),
    startsAt: dateTime.optional().openapi({
      description: "The rule operates from this time. Without it, it operates immediately",
      example: "2027-11-26T09:00:00Z",
    }),
    endsAt: dateTime.optional().openapi({
      description: "The rule stops at this time. Without it, it does not stop",
      example: "2027-11-30T09:00:00Z",
    }),
  })
  .refine(({ queries = [], collections = [] }) => queries.length + collections.length > 0, {
    message: "The rule has no search text and no collection",
  })
  .refine(
    ({ pin = [], hide = [], boost = [], bury = [] }) =>
      pin.length + hide.length + boost.length + bury.length > 0,
    { message: "The rule has no action" },
  )
  // A time that is not valid gives NaN, and has its own error.
  .refine((rule) => !(startOf(rule) >= endOf(rule)), {
    message: "The end of a rule must be after its start",
  })
  .refine(
    ({ hide = [], boost = [], bury = [] }) =>
      hide.length + boost.length + bury.length <= MAX_TARGETS,
    {
      message: `A rule can have ${MAX_TARGETS} parts in "hide", "boost" and "bury" together. One part can have many products or values`,
    },
  )
  .refine(
    ({ hide = [], boost = [], bury = [] }) =>
      [...hide, ...boost, ...bury].reduce((sum, target) => sum + sizeOf(target), 0) <= MAX_SELECTED,
    {
      message: `A rule can have ${MAX_SELECTED} products and values at most, and ${MAX_PINNED} pinned products`,
    },
  )
  .refine(
    ({ hide = [], boost = [], bury = [] }) =>
      [...hide, ...boost, ...bury].flatMap(collectionsOf).length <= MAX_TARGET_COLLECTIONS,
    {
      message: `A rule can select the products of ${MAX_TARGET_COLLECTIONS} collections in "hide", "boost" and "bury" together`,
    },
  )
  .openapi("Rule");

const ofText = (text: string, locale: string) =>
  `${languageOf(locale).code} ${textKey(text, locale)}`;
const ofCollection = (id: string) => `collection ${id}`;

/** One rule can have two texts that are equal for a shopper. */
const listsOf = ({ queries = [], collections = [] }: Pick<Rule, "queries" | "collections">) =>
  new Set([
    ...queries.flatMap((text) => textKeys(text).map(([code, key]) => `${code} ${key}`)),
    ...collections.map(ofCollection),
  ]);

/**
 * The lists that the check of a request counts. "Print" and "printer" are equal in German, but most
 * stores do not use German. So only the exact text and an English plural count here.
 */
const countedListsOf = ({
  queries = [],
  collections = [],
}: Pick<Rule, "queries" | "collections">) =>
  new Set([
    ...queries.flatMap((text) => [ofText(text, ""), ofText(text, "en")]),
    ...collections.map(ofCollection),
  ]);

/** The page of each text. */
function collectPages() {
  const pages = new Map<string, string>();
  return {
    /** True when each text goes to this page already. */
    has: ({ queries, url }: Redirect) =>
      queries.every((text) => pages.get(ofText(text, "")) === url),
    /** Gives a text that has a page already, and then adds nothing. */
    add(redirect: Redirect): string | undefined {
      const all: string[] = [];
      for (const text of redirect.queries) {
        const lists = [...countedListsOf({ queries: [text] })];
        if (lists.some((list) => pages.has(list))) return text;
        all.push(...lists);
      }
      for (const list of all) pages.set(list, redirect.url);
      return undefined;
    },
  };
}

/** Finds a text with two pages. */
async function hasOnePage(redirects: Redirect[]) {
  const pages = collectPages();
  for (const redirect of redirects) {
    await pause();
    if (pages.add(redirect) !== undefined) return false;
  }
  return true;
}

/** Counts the rules that a shopper of each market gets in one list. */
function countRulesOfList() {
  let forAll = 0;
  const own = new Map<string, number>();
  /** How many markets have so many own rules. A search for the maximum would read all markets. */
  const markets = Array.from({ length: MAX_RULES_OF_LIST + 1 }, () => 0);
  const addMarkets = (count: number, change: 1 | -1) => {
    markets[count] = (markets[count] ?? 0) + change;
  };
  return {
    /** False when the shoppers of a market now get too many rules. */
    change({ markets: ids }: Rule, change: 1 | -1) {
      if (!ids) forAll += change;
      for (const id of ids ?? []) {
        const before = own.get(id) ?? 0;
        const after = before + change;
        if (after > MAX_RULES_OF_LIST) return false;
        own.set(id, after);
        addMarkets(before, -1);
        addMarkets(after, 1);
      }
      const most = markets.findLastIndex((count, rules) => rules > 0 && count > 0);
      return forAll + Math.max(most, 0) <= MAX_RULES_OF_LIST;
    },
  };
}

/** Finds a list with too many rules that operate at the same time in one market. */
async function hasFewRulesAtOnce(rules: Rule[]) {
  const changes = new Map<string, [time: number, change: 1 | -1, rule: Rule][]>();
  for (const rule of rules) {
    await pause();
    for (const list of countedListsOf(rule)) {
      const all = changes.get(list) ?? [];
      changes.set(list, all);
      all.push([startOf(rule), 1, rule], [endOf(rule), -1, rule]);
    }
  }
  for (const all of changes.values()) {
    await pause();
    // One rule can start at the time when a different one ends.
    all.sort(([one, up], [other, down]) => (one === other ? up - down : one - other));
    const counts = countRulesOfList();
    for (const [, change, rule] of all) if (!counts.change(rule, change)) return false;
  }
  return true;
}

const synonymText = wellFormed(100);
/** Gives undefined for a correct text. */
function errorIn(text: string): string | undefined {
  if (!hasWord(text)) return "The text has no word";
  if (textKey(text, "").split(" ").length > MAX_SYNONYM_WORDS) {
    return `The text can have ${MAX_SYNONYM_WORDS} words at most. Each Chinese or Japanese character is a word, but not in Katakana`;
  }
  if (countTextParts(text) > MAX_SYNONYM_PARTS) {
    return `The text can have ${MAX_SYNONYM_PARTS} parts at most. A sign in a word, such as the hyphen in "t-shirt", starts a new part`;
  }
  return undefined;
}
const synonymTexts = (min: number) =>
  z
    .array(synonymText)
    .min(min, min === 1 ? "Write one text or more" : "Write two texts or more")
    .max(MAX_SYNONYMS + 1, `Write ${MAX_SYNONYMS + 1} texts at most`);
const OneSynonym = z
  .union([
    z.strictObject({
      words: synonymTexts(2).openapi({
        description: "A search for one of these texts also finds the products of the others",
        example: ["sofa", "couch"],
      }),
    }),
    z.strictObject({
      from: synonymTexts(1).openapi({ example: ["laptop"] }),
      to: synonymTexts(1).openapi({
        description: 'A search for a text in "from" also finds the products of these texts',
        example: ["notebook"],
      }),
    }),
  ])
  .openapi("Synonym");

const toDirections = (one: SynonymTexts) =>
  "words" in one ? { from: one.words, to: one.words } : one;

/** The synonyms of each text, as a shopper with this language gets them. */
function collectSynonyms(locale: string) {
  const synonymsOf = new Map<string, Set<string>>();
  function pairsOf(one: SynonymTexts) {
    const { from, to } = toDirections(one);
    // A key needs some time, and each text is in many pairs.
    const others = to.map((text) => textKey(text, locale));
    return from.map((text) => {
      const own = textKey(text, locale);
      return { text, own, others: others.filter((other) => other !== own) };
    });
  }
  return {
    /** True when each text has these synonyms already. */
    has: (one: SynonymTexts) =>
      pairsOf(one).every(({ own, others }) =>
        others.every((other) => synonymsOf.get(own)?.has(other)),
      ),
    /** Gives a text that would have too many synonyms, and then adds nothing. */
    add(one: SynonymTexts): string | undefined {
      const next = new Map<string, Set<string>>();
      for (const { text, own, others } of pairsOf(one)) {
        const synonyms = new Set([...(synonymsOf.get(own) ?? []), ...others]);
        if (synonyms.size > MAX_SYNONYMS) return text;
        next.set(own, synonyms);
      }
      for (const [own, synonyms] of next) synonymsOf.set(own, synonyms);
      return undefined;
    },
  };
}

async function hasFewSynonyms(all: SynonymTexts[]) {
  const synonyms = collectSynonyms("en");
  for (const one of all) {
    await pause();
    if (synonyms.add(one) !== undefined) return false;
  }
  return true;
}
const TOO_MANY_SYNONYMS = `A text can have ${MAX_SYNONYMS} synonyms at most`;

/** Here and not in the schema of one text, because the schema cannot make a pause between two texts. */
async function refuseSynonyms(all: SynonymTexts[], context: z.RefinementCtx) {
  let isCorrect = true;
  for (const [place, one] of all.entries()) {
    await pause();
    for (const [field, texts] of Object.entries(one) as [string, string[]][]) {
      for (const [index, text] of texts.entries()) {
        const message = errorIn(text);
        if (!message) continue;
        isCorrect = false;
        context.addIssue({ code: "custom", path: [place, field, index], message });
      }
    }
  }
  if (isCorrect && !(await hasFewSynonyms(all))) {
    context.addIssue({ code: "custom", message: TOO_MANY_SYNONYMS });
  }
}

const STOREFRONT = "https://storefront.invalid";

/**
 * True for a page of the storefront, or for a secure page of a different site. A browser ignores
 * some characters in an address, so that a script or a different site can look like a page.
 */
function isPage(address: string) {
  if (/[\s\\\p{C}]/u.test(address) || !/^(\/(?!\/)|https:\/\/)/i.test(address)) return false;
  if (!URL.canParse(address, STOREFRONT)) return false;
  const { origin, protocol, username, password, pathname } = new URL(address, STOREFRONT);
  if (protocol !== "https:" || username || password) return false;
  // A storefront that uses only the path must not go to a different site: "/.//example.com".
  return !address.startsWith("/") || (origin === STOREFRONT && !pathname.startsWith("//"));
}

const OneRedirect = z
  .strictObject({
    queries: queriesSchema
      .min(1, "Write one text or more")
      .openapi({ example: ["delivery", "shipping costs"] }),
    url: wellFormed(2000)
      .refine(isPage, 'The address must start with "/" or "https://", and have no spaces')
      .openapi({ example: "/pages/delivery" }),
  })
  .openapi("Redirect");

/** A person cannot correct more of them at one time, and each of them makes the answer longer. */
const MAX_FAULTS = 100;
/** A correct entry has less than half of these: products, values, texts and names of fields. */
const MAX_PARTS = 2000;

/** Counts only until the limit, because one entry can fill the full request. */
function hasFewParts(entry: unknown) {
  let count = 0;
  const waiting = [entry];
  while (waiting.length > 0) {
    const one = waiting.pop();
    if (typeof one !== "object" || one === null) continue;
    const parts = Object.values(one);
    count += parts.length;
    if (count > MAX_PARTS) return false;
    for (const part of parts) waiting.push(part);
  }
  return true;
}

/**
 * The list of a request. The schema of a list examines all entries without a pause, and the other
 * requests wait for it. This one makes pauses, and it stops when it has many faults.
 */
const listInParts = <T>(
  Entry: z.ZodType<T>,
  name: string,
  examine: (all: T[], context: z.RefinementCtx) => Promise<void>,
) =>
  z
    .array(z.unknown())
    .max(MAX_RULES)
    .transform(async (entries, context) => {
      const correct: T[] = [];
      let faults = 0;
      for (const [place, entry] of entries.entries()) {
        await pause();
        if (!hasFewParts(entry)) {
          faults++;
          const message = `The entry has more than ${MAX_PARTS} parts`;
          context.addIssue({ code: "custom", path: [place], message });
        } else {
          const { success, data, error } = Entry.safeParse(entry);
          if (success) correct.push(data);
          for (const { path, message } of error?.issues.slice(0, MAX_FAULTS - faults) ?? []) {
            faults++;
            context.addIssue({ code: "custom", path: [place, ...path], message });
          }
        }
        if (faults >= MAX_FAULTS) break;
      }
      if (faults === 0) await examine(correct, context);
      return correct;
    })
    .openapi({
      type: "array",
      maxItems: MAX_RULES,
      items: { $ref: `#/components/schemas/${name}` },
    });

/** Refuses the full list with one message. */
const mustPass =
  <T>(isCorrect: (all: T[]) => Promise<boolean>, message: string) =>
  async (all: T[], context: z.RefinementCtx) => {
    if (!(await isCorrect(all))) context.addIssue({ code: "custom", message });
  };

const newEntries = (name: string) =>
  z
    .array(z.unknown())
    .max(MAX_RULES, `A list can have ${MAX_RULES.toLocaleString("en")} entries at most`)
    .optional()
    .openapi({
      type: "array",
      maxItems: MAX_RULES,
      items: { $ref: `#/components/schemas/${name}` },
    });
export const NewEntries = z
  .strictObject({ synonyms: newEntries("Synonym"), redirects: newEntries("Redirect") })
  .openapi("NewEntries");

/** What a list does with a new entry. */
export const Verdict = z
  .discriminatedUnion("state", [
    z.object({ state: z.literal("new") }),
    z.object({ state: z.literal("known") }),
    z.object({ state: z.literal("refused"), error: z.string() }),
  ])
  .openapi("EntryVerdict", {
    description:
      '"new": the draft can have the entry. "known": the draft or an entry before it does the same already. "refused": the draft cannot have it, for the reason in `error`',
  });
type Verdict = z.infer<typeof Verdict>;

const MAX_QUOTED = 60;
const quote = (text: string, message: string): Verdict => {
  const start = text.length > MAX_QUOTED ? `${text.slice(0, MAX_QUOTED).toWellFormed()}…` : text;
  return { state: "refused", error: `“${start}”: ${message}` };
};

/** The first fault of an entry, with the text that has it. */
function refusalOf(entry: unknown, { issues: [first] }: z.ZodError): Verdict {
  // With too many texts in a list, zod does not tell which form of a synonym the entry has.
  const tooMany =
    first?.code === "invalid_union"
      ? first.errors.flat().find(({ code }) => code === "too_big")
      : undefined;
  const { path = [], message = "The entry is not valid" } = tooMany ?? first ?? {};
  const at = (value: unknown, key: PropertyKey) => (value as Record<PropertyKey, unknown>)?.[key];
  const text = path.reduce(at, entry);
  return typeof text === "string" && text
    ? quote(text, message)
    : { state: "refused", error: message };
}

/** Examines each new entry as a save does. The next ones do not see an entry that is refused. */
async function judge<T>(
  Entry: z.ZodType<T>,
  present: T[],
  entries: unknown[],
  list: { has(one: T): boolean; add(one: T): Verdict | undefined },
) {
  let count = present.length;
  for (const one of present) {
    await pause();
    list.add(one);
  }
  const verdicts: Verdict[] = [];
  for (const entry of entries) {
    await pause();
    verdicts.push(judgeOne(entry));
  }
  return verdicts;

  function judgeOne(entry: unknown): Verdict {
    if (!hasFewParts(entry)) {
      return { state: "refused", error: `The entry has more than ${MAX_PARTS} parts` };
    }
    const { data, error } = Entry.safeParse(entry);
    if (error) return refusalOf(entry, error);
    if (list.has(data)) return { state: "known" };
    if (count >= MAX_RULES) {
      const max = MAX_RULES.toLocaleString("en");
      return { state: "refused", error: `The list can have ${max} entries at most` };
    }
    const refusal = list.add(data);
    if (!refusal) count++;
    return refusal ?? { state: "new" };
  }
}

export function judgeSynonyms(present: SynonymTexts[], entries: unknown[]) {
  // A plural is equal only in some languages. So it counts for the limit, but it is not a copy.
  const [exact, counted] = [collectSynonyms(""), collectSynonyms("en")];
  return judge(OneSynonym, present, entries, {
    // Texts without a word are equal to all others, but a save refuses them.
    has: (one) => exact.has(one) && !Object.values(one).flat().some(errorIn),
    add(one) {
      for (const text of Object.values(one).flat()) {
        const message = errorIn(text);
        if (message) return quote(text, message);
      }
      const full = counted.add(one);
      if (full !== undefined) return quote(full, TOO_MANY_SYNONYMS);
      exact.add(one);
      return undefined;
    },
  });
}

export function judgeRedirects(present: Redirect[], entries: unknown[]) {
  const pages = collectPages();
  return judge(OneRedirect, present, entries, {
    has: pages.has,
    add(one) {
      const taken = pages.add(one);
      const message =
        "The text is in a different redirect already. One redirect can have more than one text";
      return taken === undefined ? undefined : quote(taken, message);
    },
  });
}

const SYNONYMS_DESCRIPTION =
  "Texts that mean the same, for all languages. A synonym of a synonym does not count";
const REDIRECTS_DESCRIPTION = "The pages that the storefront shows for some search texts";

/** For the answers. */
export const ruleSetShape = {
  rules: z.array(OneRule).max(MAX_RULES),
  synonyms: z
    .array(OneSynonym)
    .max(MAX_RULES)
    .optional()
    .openapi({ description: SYNONYMS_DESCRIPTION }),
  redirects: z
    .array(OneRedirect)
    .max(MAX_RULES)
    .optional()
    .openapi({ description: REDIRECTS_DESCRIPTION }),
  filters: allStoreFilters.optional(),
};

/** For the requests. */
export const newRuleSetShape = {
  rules: listInParts(
    OneRule,
    "Rule",
    mustPass(
      hasFewRulesAtOnce,
      `A search text or a collection can be in ${MAX_RULES_OF_LIST} rules at the same time, for the shoppers of one market`,
    ),
  ),
  synonyms: listInParts(OneSynonym, "Synonym", refuseSynonyms)
    .optional()
    .openapi({ description: SYNONYMS_DESCRIPTION }),
  redirects: listInParts(
    OneRedirect,
    "Redirect",
    mustPass(hasOnePage, "A search text has two pages"),
  )
    .optional()
    .openapi({ description: REDIRECTS_DESCRIPTION }),
  filters: newStoreFilters.optional(),
};

export const RULES_DESCRIPTION =
  "Pinned products are first, then boosted, then normal, then buried. In each group, the products keep their usual order. For a product with more than one action, the first of these wins: hide, pin, bury, boost. When two rules pin products, those of the first rule are first. A shopper who sorts by price gets the products of the rules, in the order of the price.";

/** The places of rules in the rule set. */
export interface PlacesOfList {
  /** The rules for the shoppers of the market. */
  own: number[];
  otherMarkets: number[];
}

/** All rules of one list together. */
export interface ActiveListRules extends ListRules {
  /** The places of these rules in the rule set. */
  places: number[];
}

/** Who gets the rules. */
export interface Audience {
  /** In milliseconds since 1970. */
  at: number;
  /** Without a market, only the rules for all markets operate. */
  market?: string;
}

/** The rules in a form that answers a search fast. */
export interface ActiveRules {
  version: number;
  /** Gives undefined for a list without a rule for this audience. */
  forText(text: string, locale: string, audience: Audience): ActiveListRules | undefined;
  forCollection(id: string, audience: Audience): ActiveListRules | undefined;
  /** All rules of the list, also those that operate at a different time. */
  placesForText(text: string, locale: string, market: string): PlacesOfList;
  placesForCollection(id: string, market: string): PlacesOfList;
  /** The address of a page for this text. */
  redirectFor(text: string, locale: string): string | undefined;
  /** Absent when the store has none. */
  synonyms?: Synonyms;
  /** They operate in each list, also in one without a rule. */
  filters: StoreFilter[];
}

const toTargets = (all: RuleProducts[] = []) =>
  all.flatMap((one): RuleTarget[] => {
    const target = "products" in one ? { by: "id" as const, values: one.products } : toTarget(one);
    return target ? [target] : [];
  });

export async function activate(
  version: number,
  { rules, synonyms = [], redirects = [], filters = [] }: RuleSet,
): Promise<ActiveRules> {
  const pages = new Map<string, string>();
  for (const redirect of redirects) {
    await pause();
    for (const list of listsOf(redirect)) if (!pages.has(list)) pages.set(list, redirect.url);
  }
  // The lists of a rule share its content, because a rule can have many lists and many products.
  type OneRule = ActiveListRules & {
    start: number;
    end: number;
    markets: Set<string> | undefined;
  };
  const lists = new Map<string, OneRule[]>();
  for (const [place, rule] of rules.entries()) {
    await pause();
    const own = {
      start: startOf(rule),
      end: endOf(rule),
      markets: rule.markets && new Set(rule.markets),
      places: [place],
      hide: toTargets(rule.hide),
      pin: rule.pin ?? [],
      bury: toTargets(rule.bury),
      boost: toTargets(rule.boost),
    };
    for (const list of listsOf(rule)) {
      const others = lists.get(list);
      if (others) others.push(own);
      else lists.set(list, [own]);
    }
  }
  const isFor = ({ markets }: OneRule, market: string | undefined) =>
    !markets || (market !== undefined && markets.has(market));
  function placesOf(list: string, market: string): PlacesOfList {
    const all = lists.get(list) ?? [];
    const placesWhere = (isOwn: boolean) =>
      all.flatMap((rule) => (isFor(rule, market) === isOwn ? rule.places : []));
    return { own: placesWhere(true), otherMarkets: placesWhere(false) };
  }
  const activeIn = (list: string, { at, market }: Audience) =>
    lists.get(list)?.filter((rule) => rule.start <= at && at < rule.end && isFor(rule, market)) ??
    [];
  const find = (
    list: string,
    audience: Audience,
    exactList = list,
  ): ActiveListRules | undefined => {
    let all = activeIn(list, audience);
    // Only texts that are equal in German can have so many. The rules of the exact text come first.
    if (all.length > MAX_RULES_OF_LIST) {
      all = [...new Set([...activeIn(exactList, audience), ...all])].slice(0, MAX_RULES_OF_LIST);
    }
    return all.length === 0
      ? undefined
      : {
          places: all.flatMap(({ places }) => places),
          hide: all.flatMap(({ hide }) => hide),
          pin: [...new Set(all.flatMap(({ pin }) => pin))],
          bury: all.flatMap(({ bury }) => bury),
          boost: all.flatMap(({ boost }) => boost),
        };
  };
  return {
    version,
    filters,
    forText: (text, locale, audience) => find(ofText(text, locale), audience, ofText(text, "")),
    forCollection: (id, audience) => find(ofCollection(id), audience),
    placesForText: (text, locale, market) => placesOf(ofText(text, locale), market),
    placesForCollection: (id, market) => placesOf(ofCollection(id), market),
    redirectFor: (text, locale) => pages.get(ofText(text, "")) ?? pages.get(ofText(text, locale)),
    ...(synonyms.length > 0 && {
      synonyms: await createSynonyms(synonyms.map(toDirections), pause),
    }),
  };
}
