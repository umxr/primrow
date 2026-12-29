import {
  ACTION_NAMES,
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
    added: [...now].filter((one) => !old.has(one)),
    removed: [...old].filter((one) => !now.has(one)),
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
/** The values of each filter. A product with one of them is in the action, whatever their order. */
function valuesOf(parts: RuleProducts[] = []) {
  const all = new Map<string, string[]>();
  for (const one of parts) {
    if ("filter" in one) all.set(one.filter, [...(all.get(one.filter) ?? []), ...one.values]);
  }
  return all;
}

function describeRule(before: Rule, after: Rule, titleOf: (collection: string) => string) {
  const pins = describeProducts(ACTION_NAMES.pin, before.pin ?? [], after.pin ?? []);
  const others = GROUP_ACTIONS.flatMap((action) => {
    const name = ACTION_NAMES[action];
    const [old, now] = [valuesOf(before[action]), valuesOf(after[action])];
    const filters = [...new Set([...now.keys(), ...old.keys()])].map((filter) => ({
      filter,
      ...compare(old.get(filter) ?? [], now.get(filter) ?? []),
    }));
    const tell = (text: string, filter: string, values: string[]) =>
      values.length > 0
        ? [`${name} ${text} products with ${describe({ filter, values }, titleOf)}.`]
        : [];
    return [
      ...describeProducts(name, idsOf(before[action]), idsOf(after[action])),
      ...filters.flatMap(({ filter, added }) => tell("now has", filter, added)),
      ...filters.flatMap(({ filter, removed }) => tell("no longer has", filter, removed)),
    ];
  });
  return [...pins, ...others];
}

/** Two rules can be the same rule when they are for the same texts, collections and times. */
const listsOf = ({ queries = [], collections = [], startsAt, endsAt }: Rule) =>
  JSON.stringify([
    queries.toSorted(),
    collections.toSorted(),
    startsAt && Date.parse(startsAt),
    endsAt && Date.parse(endsAt),
  ]);

/** Gives the place of each rule in the first version, or undefined for a new rule. */
function findOld(before: Rule[], after: Rule[]) {
  const free = new Set(before.keys());
  const places = after.map((): number | undefined => undefined);
  // A rule without a change comes first. More than one rule can be for the same list.
  for (const textOf of [(rule: Rule) => JSON.stringify(rule), listsOf]) {
    const texts = before.map(textOf);
    for (const [place, rule] of after.entries()) {
      if (places[place] !== undefined) continue;
      const text = textOf(rule);
      const old = [...free].find((place) => texts[place] === text);
      if (old === undefined) continue;
      places[place] = old;
      free.delete(old);
    }
  }
  return { places, removed: [...free].flatMap((place) => before[place] ?? []) };
}

/** Tells in words what is different in the second version. */
export function describeChanges(
  before: RuleSet,
  after: RuleSet,
  titleOf: (collection: string) => string,
): string[] {
  const nameOf = ({ queries = [], collections = [], ...rule }: Rule) => {
    const lists = [...queries.map((text) => `“${text}”`), ...collections.map(titleOf)].join(", ");
    return isPlan(rule) ? `${lists} (${describeTimes(rule)})` : lists;
  };
  const { places, removed } = findOld(before.rules, after.rules);
  const changed = after.rules.flatMap((rule, place) => {
    const old = before.rules[places[place] ?? -1];
    const texts = describeRule(old ?? {}, rule, titleOf);
    if (old && old.name !== rule.name) {
      texts.push(rule.name ? `Its name is now “${rule.name}”.` : "It has no name now.");
    }
    return texts.length > 0 ? [`${nameOf(rule)}: ${texts.join(" ")}`] : [];
  });
  // The order decides between the pinned products of two rules.
  const kept = places.filter((place) => place !== undefined);
  const isSameOrder = kept.every((place, index) => place > (kept[index - 1] ?? -1));

  const describeTexts = <T>(name: string, describe: (one: T) => string, from?: T[], to?: T[]) => {
    const texts = compare((from ?? []).map(describe), (to ?? []).map(describe));
    return [
      ...texts.added.map((text) => `${name} added: ${text}`),
      ...texts.removed.map((text) => `${name} removed: ${text}`),
    ];
  };
  return [
    ...changed,
    ...removed.map((rule) => `${nameOf(rule)}: the rule is gone.`),
    ...(isSameOrder ? [] : ["The rules have a different order."]),
    ...describeTexts("Synonym", describeSynonym, before.synonyms, after.synonyms),
    ...describeTexts("Redirect", describeRedirect, before.redirects, after.redirects),
  ];
}
