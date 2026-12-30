import type { StoreFilter } from "./filters.ts";
import { isPlan, isSameTime, type Limits } from "./times.ts";

/** The products of a rule: these IDs, or each product with one of the values. */
export type RuleProducts = { products: string[] } | { filter: string; values: string[] };
export type Condition = Extract<RuleProducts, { filter: string }>;

export interface Rule extends Limits {
  name?: string;
  queries?: string[];
  collections?: string[];
  pin?: string[];
  boost?: RuleProducts[];
  bury?: RuleProducts[];
  hide?: RuleProducts[];
}

export type Synonym = { words: string[] } | { from: string[]; to: string[] };
export interface Redirect {
  queries: string[];
  url: string;
}

/** Each view changes one part, and the server gets the rest back as it was. */
export interface Draft {
  version: number;
  published: boolean;
  rules: Rule[];
  synonyms?: Synonym[];
  redirects?: Redirect[];
  filters?: StoreFilter[];
}

/** The products that a person looks at: a collection, or the answer to a search. */
export type List = { collection: string; title: string } | { text: string };

/** In the order of the page. */
export const GROUP_ACTIONS = ["boost", "bury", "hide"] as const;
export type GroupAction = (typeof GROUP_ACTIONS)[number];
export type Action = "pin" | GroupAction;

/** The rules of the store, as one list needs them. */
export interface ListRules {
  /**
   * The rule for this list and for no other one, at the selected time and for the selected shoppers.
   * The page changes only this.
   */
  own: Rule;
  /** All other rules of the store. */
  others: Rule[];
  /** The place of the own rule between the others. */
  place: number;
  /** Those of the others that also operate in this list. */
  shared: Rule[];
}

const isForSame = ({ markets: one }: Limits, { markets: other }: Limits) =>
  one?.length === other?.length && (one ?? []).every((id) => other?.includes(id));

/** The rule is for one list only and for these shoppers, so a page for this list can change it. */
const isForOne = (rule: Rule, limits: Limits) =>
  (rule.queries?.length ?? 0) + (rule.collections?.length ?? 0) === 1 && isForSame(rule, limits);

/** The rules for this list and for no other one, which have a start or an end. */
export const plansOf = (rules: Rule[], places: number[], limits: Limits = {}) =>
  places
    .toSorted((one, other) => one - other)
    .flatMap((place) => rules[place] ?? [])
    .filter((rule) => isForOne(rule, limits) && isPlan(rule));

/** A sale is more special than a usual rule, and one market is more special than all markets. */
const rankOf = (rule: Limits) => (isPlan(rule) ? 2 : 0) + (rule.markets ? 1 : 0);

/** The rules of a list as places in the draft. Only the server knows which texts are equal. */
export interface Places {
  /** The rules that operate at the time of the list. */
  rules: number[];
  otherTimes: number[];
  /** The rules for only other markets. Absent when there are none. */
  otherMarkets?: number[];
}

/** The own rule has these limits. Without limits, it is the one for all times and all markets. */
export function splitRules(
  rules: Rule[],
  { rules: places, otherTimes, otherMarkets = [] }: Places,
  list: List,
  limits: Limits = {},
): ListRules {
  const isOwn = (rule: Rule) => isForOne(rule, limits) && isSameTime(rule, limits);
  // The clock of the person can be different from that of the server.
  const all = [...places, ...otherTimes, ...otherMarkets];
  const ownPlace = all.find((place) => rules[place] && isOwn(rules[place]));
  const others = rules.filter((_, place) => place !== ownPlace);
  const shared = places.flatMap((place) =>
    place !== ownPlace && rules[place] ? [rules[place]] : [],
  );
  const lists = "text" in list ? { queries: [list.text] } : { collections: [list.collection] };
  const empty: Rule = { ...lists, ...limits };
  const ranked = all.flatMap((place) => {
    const rule = rules[place];
    return rule && place !== ownPlace ? [{ rank: rankOf(rule), place: others.indexOf(rule) }] : [];
  });
  const rank = rankOf(limits);
  // The first rule wins, and a person who pins a product wants to see it first.
  const before = [
    ...(shared[0] ? [others.indexOf(shared[0])] : []),
    // A new rule also goes before the more usual rules that this person does not see now.
    ...ranked.flatMap((one) => (ownPlace === undefined && one.rank < rank ? [one.place] : [])),
  ];
  const last = ownPlace ?? others.length;
  // But it stays behind each more special rule that is before it, such as a sale of a different time or
  // a rule for only one market. Without this, a change of today could take the first places from the
  // next sale.
  const behind = ranked.filter((one) => one.rank > rank && one.place < last);
  return {
    own: (ownPlace !== undefined && rules[ownPlace]) || empty,
    others,
    shared,
    place: Math.max(Math.min(last, ...before), ...behind.map(({ place }) => place + 1)),
  };
}

export const hasAction = ({ pin = [], boost = [], bury = [], hide = [] }: Rule) =>
  pin.length + boost.length + bury.length + hide.length > 0;

/** The opposite of `splitRules`. The server refuses a rule without an action. */
export const joinRules = ({ own, others, place }: ListRules): Rule[] =>
  hasAction(own) ? others.toSpliced(place, 0, own) : others;

const hasProduct = (id: string) => (one: RuleProducts) =>
  "products" in one && one.products.includes(id);

/** The action of the rule for this one product. */
export function actionOf(rule: Rule, id: string): Action | undefined {
  if (rule.pin?.includes(id)) return "pin";
  return GROUP_ACTIONS.find((action) => rule[action]?.some(hasProduct(id)));
}

/** An action without a product goes away. */
function withPart(rule: Rule, action: Action, part: string[] | RuleProducts[]): Rule {
  const { [action]: _, ...rest } = rule;
  return part.length > 0 ? { ...rest, [action]: part } : rest;
}

function withoutProduct(rule: Rule, id: string): Rule {
  let next = withPart(
    rule,
    "pin",
    (rule.pin ?? []).filter((one) => one !== id),
  );
  for (const action of GROUP_ACTIONS) {
    const parts = (rule[action] ?? []).flatMap((one): RuleProducts[] => {
      if (!("products" in one)) return [one];
      const products = one.products.filter((product) => product !== id);
      return products.length > 0 ? [{ products }] : [];
    });
    next = withPart(next, action, parts);
  }
  return next;
}

/** One product has one action. A pinned product goes behind the other pinned products. */
export function setAction(rule: Rule, id: string, action: Action | undefined): Rule {
  if (actionOf(rule, id) === action) return rule;
  const next = withoutProduct(rule, id);
  if (!action) return next;
  if (action === "pin") return { ...next, pin: [...(next.pin ?? []), id] };
  const parts = next[action] ?? [];
  const products = parts.flatMap((one) => ("products" in one ? one.products : []));
  const conditions = parts.filter((one) => !("products" in one));
  return { ...next, [action]: [...conditions, { products: [...products, id] }] };
}

/** Pins the product directly before or after a different pinned product. */
export function pinBeside(rule: Rule, id: string, side: "before" | "after", other: string): Rule {
  if (id === other) return rule;
  const next = withoutProduct(rule, id);
  const pin = next.pin ?? [];
  const place = pin.indexOf(other);
  if (place < 0) return { ...next, pin: [...pin, id] };
  return { ...next, pin: pin.toSpliced(side === "before" ? place : place + 1, 0, id) };
}

const isSame = (one: RuleProducts, other: RuleProducts) =>
  JSON.stringify(one) === JSON.stringify(other);

export function addCondition(rule: Rule, action: GroupAction, { filter, values }: Condition): Rule {
  const condition = { filter, values };
  const parts = rule[action] ?? [];
  if (parts.some((one) => isSame(one, condition))) return rule;
  return { ...rule, [action]: [...parts, condition] };
}

export const removeCondition = (rule: Rule, action: GroupAction, condition: Condition): Rule =>
  withPart(
    rule,
    action,
    (rule[action] ?? []).filter((one) => !isSame(one, condition)),
  );

/** The parts of a rule that are about many products. */
export const conditionsOf = (rule: Rule) =>
  GROUP_ACTIONS.flatMap((action) =>
    (rule[action] ?? []).flatMap((one) => ("filter" in one ? [{ action, condition: one }] : [])),
  );

/** The IDs of the collections whose products the rule selects. */
export const collectionsIn = (rule: Rule) =>
  conditionsOf(rule).flatMap(({ condition: { filter, values } }) =>
    filter === IN_COLLECTION ? values : [],
  );

/** The products that the rule hides one by one. */
export const hiddenBy = ({ hide = [] }: Rule) =>
  hide.flatMap((one) => ("products" in one ? one.products : []));

export const ACTION_NAMES: Record<Action, string> = {
  pin: "Pin",
  boost: "Boost",
  bury: "Bury",
  hide: "Hide",
};

/** The values of this filter are IDs. All others have values that a person can read. */
export const IN_COLLECTION = "collection";
export const FILTER_NAMES: Record<string, string> = {
  vendor: "Vendor",
  tag: "Tag",
  type: "Type",
  [IN_COLLECTION]: "Collection",
  available: "Availability",
};
export const AVAILABILITY: Record<string, string> = { true: "In stock", false: "Sold out" };

const MAX_NAMED_VALUES = 5;
/** A rule or a group of a program can have hundreds of values. */
export function listOf(texts: string[]) {
  const more = texts.length - MAX_NAMED_VALUES;
  return `${texts.slice(0, MAX_NAMED_VALUES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** For example "Tag: new, sale". */
export function describe({ filter, values }: Condition, titleOf: (collection: string) => string) {
  // Without a name here, such as "option.Color", the last part is the name of the merchant.
  const name = FILTER_NAMES[filter] ?? filter.slice(filter.indexOf(".") + 1);
  const toText = (value: string) => {
    if (filter === IN_COLLECTION) return titleOf(value);
    return filter === "available" ? (AVAILABILITY[value] ?? value) : value;
  };
  return `${name}: ${listOf(values.map(toText))}`;
}

export const nameOf = (list: List) => ("text" in list ? `“${list.text}”` : list.title);

/** A comma is between two texts, but not when it is a part of a number, such as in "1,5 Liter". */
export const BETWEEN_TEXTS = /(?<!\d),|,(?!\d)/;
export const toTexts = (value: string) => [
  ...new Set(
    value
      .split(BETWEEN_TEXTS)
      .map((text) => text.trim())
      .filter(Boolean),
  ),
];

export const describeSynonym = (one: Synonym) =>
  "words" in one ? one.words.join(" = ") : `${one.from.join(", ")} → ${one.to.join(", ")}`;
export const describeRedirect = ({ queries, url }: Redirect) => `${queries.join(", ")} → ${url}`;
