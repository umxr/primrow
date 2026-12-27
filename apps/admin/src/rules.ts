/** The products of a rule: these IDs, or each product with one of the values. */
export type RuleProducts = { products: string[] } | { filter: string; values: string[] };
export type Condition = Extract<RuleProducts, { filter: string }>;

export interface Rule {
  name?: string;
  queries?: string[];
  collections?: string[];
  pin?: string[];
  boost?: RuleProducts[];
  bury?: RuleProducts[];
  hide?: RuleProducts[];
  /** The rule operates only between these times. */
  startsAt?: string;
  endsAt?: string;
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
}

/** The products that a person looks at: a collection, or the answer to a search. */
export type List = { collection: string; title: string } | { text: string };

/** In the order of the page. */
export const GROUP_ACTIONS = ["boost", "bury", "hide"] as const;
export type GroupAction = (typeof GROUP_ACTIONS)[number];
export type Action = "pin" | GroupAction;

/** The rules of the store, as one list needs them. */
export interface ListRules {
  /** The rule for this list and for no other one, at all times. The page changes only this rule. */
  own: Rule;
  /** All other rules of the store. */
  others: Rule[];
  /** The place of the own rule between the others. */
  place: number;
  /** Those of the others that also operate in this list. */
  shared: Rule[];
}

/** `places` are the rules that operate in the list. Only the server knows which texts are equal. */
export function splitRules(rules: Rule[], places: number[], list: List): ListRules {
  const isOwn = ({ queries = [], collections = [], startsAt, endsAt }: Rule) =>
    queries.length + collections.length === 1 && !startsAt && !endsAt;
  const ownPlace = places.find((place) => rules[place] && isOwn(rules[place]));
  const others = rules.filter((_, place) => place !== ownPlace);
  const shared = places.flatMap((place) =>
    place !== ownPlace && rules[place] ? [rules[place]] : [],
  );
  const empty: Rule =
    "text" in list ? { queries: [list.text] } : { collections: [list.collection] };
  // The first rule wins, and a person who pins a product wants to see it first.
  const firstShared = shared[0] ? others.indexOf(shared[0]) : others.length;
  return {
    own: (ownPlace !== undefined && rules[ownPlace]) || empty,
    others,
    shared,
    place: Math.min(ownPlace ?? others.length, firstShared),
  };
}

const hasAction = ({ pin = [], boost = [], bury = [], hide = [] }: Rule) =>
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

/** The products that the rule hides one by one. */
export const hiddenBy = ({ hide = [] }: Rule) =>
  hide.flatMap((one) => ("products" in one ? one.products : []));

export const ACTION_NAMES: Record<Action, string> = {
  pin: "Pin",
  boost: "Boost",
  bury: "Bury",
  hide: "Hide",
};

export const FILTER_NAMES: Record<string, string> = {
  vendor: "Vendor",
  tag: "Tag",
  type: "Type",
  available: "Availability",
};
export const AVAILABILITY: Record<string, string> = { true: "In stock", false: "Sold out" };

const MAX_NAMED_VALUES = 5;

/** For example "Tag: new, sale". A rule of a program can have hundreds of values. */
export function describe({ filter, values }: Condition) {
  // Without a name here, such as "option.Color", the last part is the name of the merchant.
  const name = FILTER_NAMES[filter] ?? filter.slice(filter.indexOf(".") + 1);
  const all = filter === "available" ? values.map((value) => AVAILABILITY[value] ?? value) : values;
  const more = all.length - MAX_NAMED_VALUES;
  const text = all.slice(0, MAX_NAMED_VALUES).join(", ");
  return `${name}: ${text}${more > 0 ? ` and ${more} more` : ""}`;
}

export const nameOf = (list: List) => ("text" in list ? `“${list.text}”` : list.title);

export const describeSynonym = (one: Synonym) =>
  "words" in one ? one.words.join(" = ") : `${one.from.join(", ")} → ${one.to.join(", ")}`;
export const describeRedirect = ({ queries, url }: Redirect) => `${queries.join(", ")} → ${url}`;
