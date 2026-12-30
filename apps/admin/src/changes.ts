import { type Group, labelOf, type StoreFilter } from "./filters.ts";
import {
  ACTION_NAMES,
  type Draft,
  describe,
  describeRedirect,
  describeSynonym,
  GROUP_ACTIONS,
  listOf,
  type Rule,
  type RuleProducts,
} from "./rules.ts";
import { describeTimes, isPlan } from "./times.ts";

export type RuleSet = Pick<Draft, "rules" | "synonyms" | "redirects" | "filters">;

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

/** Two rules can be the same rule when they are for the same texts, collections, markets and times. */
const listsOf = ({ queries = [], collections = [], markets = [], startsAt, endsAt }: Rule) =>
  JSON.stringify([
    queries.toSorted(),
    collections.toSorted(),
    markets.toSorted(),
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

/** Only the entries of both lists have an order that can change. */
function hasNewOrder(before: string[], after: string[]) {
  const isKept = (one: string) => before.includes(one) && after.includes(one);
  return before.filter(isKept).join("\n") !== after.filter(isKept).join("\n");
}
/** The server and a program can give the names in a different order. */
const textOfLabels = ({ labels = {} }: Group) => JSON.stringify(Object.entries(labels).toSorted());

function describeGroups(before: Group[], after: Group[]) {
  const [old, now] = [before, after].map((all) => all.map(({ value }) => value)) as [
    string[],
    string[],
  ];
  const { added, removed } = compare(old, now);
  return [
    ...after
      .filter(({ value }) => added.includes(value))
      .map(({ value, values }) => `Group added: ${value} (${listOf(values)}).`),
    ...removed.map((value) => `Group removed: ${value}.`),
    ...after.flatMap((group) => {
      const same = before.find(({ value }) => value === group.value);
      if (!same) return [];
      const name = `The group “${group.value}”`;
      const values = compare(same.values, group.values);
      return [
        ...(values.added.length > 0 ? [`${name} now has: ${listOf(values.added)}.`] : []),
        ...(values.removed.length > 0 ? [`${name} no longer has: ${listOf(values.removed)}.`] : []),
        ...(textOfLabels(same) === textOfLabels(group)
          ? []
          : [`${name} has other names in other languages.`]),
      ];
    }),
    ...(hasNewOrder(old, now) ? ["The groups have a different order."] : []),
  ];
}

function describeFilters(before: StoreFilter[] = [], after: StoreFilter[] = []) {
  const [old, now] = [before.map(({ name }) => name), after.map(({ name }) => name)];
  const { added, removed } = compare(old, now);
  return [
    ...added.map((name) => `Filter added: ${labelOf(name)}`),
    ...removed.map((name) => `Filter removed: ${labelOf(name)}`),
    ...after.flatMap(({ name, groups = [] }) => {
      const same = before.find((filter) => filter.name === name);
      const texts = describeGroups(same?.groups ?? [], groups);
      return texts.length > 0 ? [`Filter ${labelOf(name)}: ${texts.join(" ")}`] : [];
    }),
    ...(hasNewOrder(old, now) ? ["The filters have a different order."] : []),
  ];
}

/** Tells in words what is different in the second version. */
export function describeChanges(
  before: RuleSet,
  after: RuleSet,
  titleOf: (collection: string) => string,
  marketOf: (id: string) => string,
): string[] {
  const nameOf = ({ queries = [], collections = [], markets = [], ...rule }: Rule) => {
    const lists = [...queries.map((text) => `“${text}”`), ...collections.map(titleOf)].join(", ");
    const limits = [
      ...(markets.length > 1 ? [`only in ${markets.length} markets`] : []),
      ...(markets.length === 1 ? markets.map((id) => `only ${marketOf(id)}`) : []),
      ...(isPlan(rule) ? [describeTimes(rule)] : []),
    ];
    return limits.length > 0 ? `${lists} (${limits.join(", ")})` : lists;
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
    ...describeFilters(before.filters, after.filters),
  ];
}
