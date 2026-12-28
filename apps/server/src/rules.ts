import { z } from "@hono/zod-openapi";
import type { Redirect, Rule, RuleProducts, RuleSet, SynonymTexts } from "@primrow/core";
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
import { toCountable } from "./filters.ts";
import { isUnique, wellFormed } from "./http.ts";
import { pause } from "./pause.ts";

const MAX_RULES = 1000;
/** A list uses all of its rules in one search, and the engine has a limit for the size of a search. */
const MAX_RULES_OF_LIST = 5;
const MAX_LISTS = 50;
const MAX_PINNED = 50;
/** All IDs and filter values of one rule, without the pinned products. */
const MAX_SELECTED = 500;
/** The engine refuses a search with more than 1,024 parts, and each of these is one part. */
const MAX_TARGETS = 50;

/** Of one text. Each of them makes a search larger. */
const MAX_SYNONYMS = 10;
const MAX_SYNONYM_WORDS = 5;
/** Without this limit, one text such as "a-b-c-..." uses the space of all synonyms in a search. */
const MAX_SYNONYM_PARTS = 10;

const productId = wellFormed(200).openapi({
  description: "The ID of a product",
  example: "gid://shopify/Product/1",
});

/** Gives undefined for a filter that a rule cannot have, because it has no exact values. */
function toTarget({ filter, values }: { filter: string; values: string[] }) {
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
          description: "vendor, type, tag, available, option.<name> or metafield.<key>",
          example: "tag",
        }),
        values: z
          .array(wellFormed(1000))
          .min(1)
          .max(MAX_SELECTED)
          .openapi({
            description:
              'The exact values, in the default language of the store. A product needs one of them. For "available", one value: "true" or "false"',
            example: ["new"],
          }),
      })
      .refine((target) => toTarget(target) !== undefined, "A rule cannot use this filter"),
  ])
  .openapi("RuleProducts");
const actions = (description: string) =>
  z.array(Products).max(MAX_TARGETS).optional().openapi({ description });
const sizeOf = (target: RuleProducts) =>
  "products" in target ? target.products.length : target.values.length;

const queriesSchema = z
  .array(wellFormed(200).refine((text) => text.trim() !== "", "The text is empty"))
  .max(MAX_LISTS);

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
      .array(wellFormed(200))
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

/** Finds a text with two pages. */
async function hasOnePage(redirects: Redirect[]) {
  const known = new Set<string>();
  for (const redirect of redirects) {
    await pause();
    for (const list of countedListsOf(redirect)) {
      if (known.has(list)) return false;
      known.add(list);
    }
  }
  return true;
}

/** Finds a list with too many rules that operate at the same time. */
async function hasFewRulesAtOnce(rules: Rule[]) {
  const changes = new Map<string, [time: number, change: 1 | -1][]>();
  for (const rule of rules) {
    await pause();
    for (const list of countedListsOf(rule)) {
      const all = changes.get(list) ?? [];
      changes.set(list, all);
      all.push([startOf(rule), 1], [endOf(rule), -1]);
    }
  }
  for (const all of changes.values()) {
    await pause();
    // One rule can start at the time when a different one ends.
    all.sort(([one, up], [other, down]) => (one === other ? up - down : one - other));
    let count = 0;
    for (const [, change] of all) {
      count += change;
      if (count > MAX_RULES_OF_LIST) return false;
    }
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
    .min(min)
    .max(MAX_SYNONYMS + 1);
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

async function hasFewSynonyms(all: SynonymTexts[]) {
  const synonymsOf = new Map<string, Set<string>>();
  for (const { from, to } of all.map(toDirections)) {
    await pause();
    // A key needs some time, and each text is in many pairs.
    const others = to.map((text) => textKey(text, "en"));
    for (const own of from.map((text) => textKey(text, "en"))) {
      const synonyms = synonymsOf.get(own) ?? new Set();
      synonymsOf.set(own, synonyms);
      for (const other of others) if (other !== own) synonyms.add(other);
    }
  }
  return [...synonymsOf.values()].every(({ size }) => size <= MAX_SYNONYMS);
}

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
    const message = `A text can have ${MAX_SYNONYMS} synonyms at most`;
    context.addIssue({ code: "custom", message });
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
    queries: queriesSchema.min(1).openapi({ example: ["delivery", "shipping costs"] }),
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
};

/** For the requests. */
export const newRuleSetShape = {
  rules: listInParts(
    OneRule,
    "Rule",
    mustPass(
      hasFewRulesAtOnce,
      `A search text or a collection can be in ${MAX_RULES_OF_LIST} rules at the same time`,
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
};

export const RULES_DESCRIPTION =
  "Pinned products are first, then boosted, then normal, then buried. In each group, the products keep their usual order. For a product with more than one action, the first of these wins: hide, pin, bury, boost. When two rules pin products, those of the first rule are first. A shopper who sorts by price gets the products of the rules, in the order of the price.";

/** All rules of one list together. */
export interface ActiveListRules extends ListRules {
  /** The places of these rules in the rule set. */
  places: number[];
}

/** The rules in a form that answers a search fast. */
export interface ActiveRules {
  version: number;
  /** Gives undefined for a list without a rule at this time, in milliseconds since 1970. */
  forText(text: string, locale: string, at: number): ActiveListRules | undefined;
  forCollection(id: string, at: number): ActiveListRules | undefined;
  /** The places of all rules of the list, also those that operate at a different time. */
  placesForText(text: string, locale: string): number[];
  placesForCollection(id: string): number[];
  /** The address of a page for this text. */
  redirectFor(text: string, locale: string): string | undefined;
  /** Absent when the store has none. */
  synonyms?: Synonyms;
}

const toTargets = (all: RuleProducts[] = []) =>
  all.flatMap((one): RuleTarget[] => {
    const target = "products" in one ? { by: "id" as const, values: one.products } : toTarget(one);
    return target ? [target] : [];
  });

export async function activate(
  version: number,
  { rules, synonyms = [], redirects = [] }: RuleSet,
): Promise<ActiveRules> {
  const pages = new Map<string, string>();
  for (const redirect of redirects) {
    await pause();
    for (const list of listsOf(redirect)) if (!pages.has(list)) pages.set(list, redirect.url);
  }
  // The lists of a rule share its content, because a rule can have many lists and many products.
  const lists = new Map<string, (ActiveListRules & { start: number; end: number })[]>();
  for (const [place, rule] of rules.entries()) {
    await pause();
    const own = {
      start: startOf(rule),
      end: endOf(rule),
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
  const placesOf = (list: string) => (lists.get(list) ?? []).flatMap(({ places }) => places);
  const activeIn = (list: string, at: number) =>
    lists.get(list)?.filter(({ start, end }) => start <= at && at < end) ?? [];
  const find = (list: string, at: number, exactList = list): ActiveListRules | undefined => {
    let all = activeIn(list, at);
    // Only texts that are equal in German can have so many. The rules of the exact text come first.
    if (all.length > MAX_RULES_OF_LIST) {
      all = [...new Set([...activeIn(exactList, at), ...all])].slice(0, MAX_RULES_OF_LIST);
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
    forText: (text, locale, at) => find(ofText(text, locale), at, ofText(text, "")),
    forCollection: (id, at) => find(ofCollection(id), at),
    placesForText: (text, locale) => placesOf(ofText(text, locale)),
    placesForCollection: (id) => placesOf(ofCollection(id)),
    redirectFor: (text, locale) => pages.get(ofText(text, "")) ?? pages.get(ofText(text, locale)),
    ...(synonyms.length > 0 && {
      synonyms: await createSynonyms(synonyms.map(toDirections), pause),
    }),
  };
}
