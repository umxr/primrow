import { z } from "@hono/zod-openapi";
import type { Rule, RuleProducts, RuleSet } from "@primrow/core";
import { type ListRules, type RuleTarget, textKey } from "@primrow/search";
import { toCountable } from "./filters.ts";
import { isUnique, wellFormed } from "./http.ts";

const MAX_RULES = 1000;
/** A list uses all of its rules in one search, and the engine has a limit for the size of a search. */
const MAX_RULES_OF_LIST = 5;
const MAX_LISTS = 50;
const MAX_PINNED = 50;
/** All IDs and filter values of one rule, without the pinned products. */
const MAX_SELECTED = 500;
/** The engine refuses a search with more than 1,024 parts, and each of these is one part. */
const MAX_TARGETS = 50;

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

const OneRule = z
  .strictObject({
    name: wellFormed(200).optional().openapi({ description: "Only for you", example: "Summer" }),
    queries: z
      .array(wellFormed(200).refine((text) => text.trim() !== "", "The text is empty"))
      .max(MAX_LISTS)
      .optional()
      .openapi({
        description:
          "The rule operates when a shopper searches for one of these texts. Capital letters, accents, spaces, signs and hyphens make no difference. A different word does",
        example: ["shirt", "shirts"],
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
  })
  .refine(({ queries = [], collections = [] }) => queries.length + collections.length > 0, {
    message: "The rule has no search text and no collection",
  })
  .refine(
    ({ pin = [], hide = [], boost = [], bury = [] }) =>
      pin.length + hide.length + boost.length + bury.length > 0,
    { message: "The rule has no action" },
  )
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

/** One rule can have two texts that are equal for a shopper. */
const listsOf = ({ queries = [], collections = [] }: Rule) =>
  new Set([...queries.map(ofText), ...collections.map(ofCollection)]);
const ofText = (text: string) => `text ${textKey(text)}`;
const ofCollection = (id: string) => `collection ${id}`;

function hasFewRulesPerList(rules: Rule[]) {
  const counts = new Map<string, number>();
  for (const list of rules.flatMap((rule) => [...listsOf(rule)])) {
    counts.set(list, (counts.get(list) ?? 0) + 1);
  }
  return [...counts.values()].every((count) => count <= MAX_RULES_OF_LIST);
}

export const ruleSetShape = {
  rules: z
    .array(OneRule)
    .max(MAX_RULES)
    .refine(
      hasFewRulesPerList,
      `A search text or a collection can be in ${MAX_RULES_OF_LIST} rules at most`,
    ),
};

export const RULES_DESCRIPTION =
  "Pinned products are first, then boosted, then normal, then buried. In each group, the products keep their usual order. For a product with more than one action, the first of these wins: hide, pin, bury, boost. When two rules pin products, those of the first rule are first. A shopper who sorts by price gets the products of the rules, in the order of the price.";

/** The rules in a form that answers a search fast. */
export interface ActiveRules {
  version: number;
  /** Gives undefined for a list without a rule. */
  forText(text: string): ListRules | undefined;
  forCollection(id: string): ListRules | undefined;
}

const toTargets = (all: RuleProducts[] = []) =>
  all.flatMap((one): RuleTarget[] => {
    const target = "products" in one ? { by: "id" as const, values: one.products } : toTarget(one);
    return target ? [target] : [];
  });

export function activate(version: number, { rules }: RuleSet): ActiveRules {
  // The lists of a rule share its content, because a rule can have many lists and many products.
  const lists = new Map<string, ListRules[]>();
  for (const rule of rules) {
    const own: ListRules = {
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
  const find = (list: string): ListRules | undefined => {
    const all = lists.get(list);
    return (
      all && {
        hide: all.flatMap(({ hide }) => hide),
        pin: [...new Set(all.flatMap(({ pin }) => pin))],
        bury: all.flatMap(({ bury }) => bury),
        boost: all.flatMap(({ boost }) => boost),
      }
    );
  };
  return {
    version,
    forText: (text) => find(ofText(text)),
    forCollection: (id) => find(ofCollection(id)),
  };
}
