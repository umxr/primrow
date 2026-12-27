import {
  ACTION_NAMES,
  type Condition,
  type Draft,
  describe,
  describeRedirect,
  describeSynonym,
  GROUP_ACTIONS,
  type Rule,
  type RuleProducts,
} from "./rules.ts";
import { describeTimes, isPlan } from "./times.ts";

export type RuleSet = Pick<Draft, "rules" | "synonyms" | "redirects">;

/** What is only in the second list, and what is only in the first one. */
function compare(before: string[], after: string[]) {
  const [old, now] = [new Set(before), new Set(after)];
  return {
    added: after.filter((one) => !old.has(one)),
    removed: before.filter((one) => !now.has(one)),
  };
}

function describeProducts(name: string, before: string[], after: string[]) {
  const { added, removed } = compare(before, after);
  const count = (length: number, word: string, withNoun: boolean) =>
    `${length} ${word}${withNoun ? ` product${length === 1 ? "" : "s"}` : ""}`;
  const parts = [
    ...(added.length > 0 ? [count(added.length, "more", true)] : []),
    ...(removed.length > 0 ? [count(removed.length, "less", added.length === 0)] : []),
  ];
  if (parts.length > 0) return [`${name} has ${parts.join(" and ")}.`];
  // Only the pinned products have an order.
  const isSame = name !== ACTION_NAMES.pin || before.join("\n") === after.join("\n");
  return isSame ? [] : [`${name} has a different order.`];
}

const idsOf = (parts: RuleProducts[] = []) =>
  parts.flatMap((one) => ("products" in one ? one.products : []));
const conditionsOf = (parts: RuleProducts[] = []) =>
  parts.flatMap((one) => ("filter" in one ? [JSON.stringify(one)] : []));
const toText = (condition: string) => describe(JSON.parse(condition) as Condition);

function describeRule(before: Rule, after: Rule) {
  const pins = describeProducts(ACTION_NAMES.pin, before.pin ?? [], after.pin ?? []);
  const others = GROUP_ACTIONS.flatMap((action) => {
    const name = ACTION_NAMES[action];
    const { added, removed } = compare(conditionsOf(before[action]), conditionsOf(after[action]));
    return [
      ...describeProducts(name, idsOf(before[action]), idsOf(after[action])),
      ...added.map((one) => `${name} now has products with ${toText(one)}.`),
      ...removed.map((one) => `${name} no longer has products with ${toText(one)}.`),
    ];
  });
  return [...pins, ...others].join(" ");
}

/** Two rules are the same rule when they are for the same texts, collections and times. */
function byLists(rules: Rule[]) {
  const all = new Map<string, Rule>();
  for (const rule of rules) {
    const lists = JSON.stringify([
      rule.queries ?? [],
      rule.collections ?? [],
      rule.startsAt,
      rule.endsAt,
    ]);
    let count = 0;
    while (all.has(`${lists} ${count}`)) count++;
    all.set(`${lists} ${count}`, rule);
  }
  return all;
}

/** Tells in words what is different in the second version. */
export function describeChanges(
  before: RuleSet,
  after: RuleSet,
  titleOf: (collection: string) => string,
): string[] {
  const nameOf = ({ queries = [], collections = [], ...times }: Rule) => {
    const lists = [...queries.map((text) => `“${text}”`), ...collections.map(titleOf)].join(", ");
    return isPlan(times) ? `${lists} (${describeTimes(times)})` : lists;
  };
  const [old, now] = [byLists(before.rules), byLists(after.rules)];
  const changed = [...now].flatMap(([lists, rule]) => {
    const text = describeRule(old.get(lists) ?? {}, rule);
    return text ? [`${nameOf(rule)}: ${text}`] : [];
  });
  const removed = [...old].flatMap(([lists, rule]) =>
    now.has(lists) ? [] : [`${nameOf(rule)}: the rule is gone.`],
  );
  // The order decides between the pinned products of two rules.
  const kept = (all: Map<string, Rule>, other: Map<string, Rule>) =>
    [...all.keys()].filter((lists) => other.has(lists)).join("\n");
  const isSameOrder = kept(old, now) === kept(now, old);

  const describeTexts = <T>(name: string, describe: (one: T) => string, from?: T[], to?: T[]) => {
    const texts = compare((from ?? []).map(describe), (to ?? []).map(describe));
    return [
      ...texts.added.map((text) => `${name} added: ${text}`),
      ...texts.removed.map((text) => `${name} removed: ${text}`),
    ];
  };
  return [
    ...changed,
    ...removed,
    ...(isSameOrder ? [] : ["The rules have a different order."]),
    ...describeTexts("Synonym", describeSynonym, before.synonyms, after.synonyms),
    ...describeTexts("Redirect", describeRedirect, before.redirects, after.redirects),
  ];
}
