import { pair, toField } from "./document.ts";
import type { Countable, Filter, FilterGroups, Range, RuleTarget } from "./engine.ts";
import type { Query } from "./opensearch-words.ts";

const FIELDS = { vendor: "vendor", productType: "productType", tag: "tags" } as const;

type FilterBy<T extends Filter["by"]> = Extract<Filter, { by: T }>;
type OptionFilter = FilterBy<"option">;
type ProductFilter = Exclude<Filter, OptionFilter | FilterBy<"price" | "available">>;

/** The products that have no `choices`. See `MAX_CHOICES`. */
export const MANY_CHOICES: Query = { term: { manyChoices: { value: true } } };

/** The filters about variants. One variant must match them all. */
export interface VariantFilters {
  options: OptionFilter[];
  price?: FilterBy<"price"> | undefined;
  available: boolean;
}

export const inRange = (field: string, { min, max }: Range): Query => ({
  range: {
    [field]: { ...(min !== undefined && { gte: min }), ...(max !== undefined && { lte: max }) },
  },
});
const isOneOf = (field: string, values: string[]): Query => ({ terms: { [field]: values } });
const pairsOf = ({ name, values }: OptionFilter) => values.map((value) => pair(name, value));
export const allOf = (filter: Query[]): Query => ({ bool: { filter } });
const inNested = (path: string, filter: Query[]): Query => ({
  nested: { path, score_mode: "none", query: allOf(filter) },
});

/** The document has each value two times: for all variants, and for those that a shopper can buy. */
export const scopeOf = ({ available }: VariantFilters) => (available ? "buyable" : "every");
/** "available" does not count, because `scopeOf` answers it. */
export const countOf = ({ options, price }: VariantFilters) => options.length + (price ? 1 : 0);

function toProductQuery(filter: ProductFilter): Query {
  switch (filter.by) {
    case "metafield":
      return isOneOf(`metafields.${toField(filter.name)}`, filter.values);
    case "number":
      return inRange(`numbers.${toField(filter.name)}`, filter);
    default:
      return isOneOf(FIELDS[filter.by], filter.values);
  }
}

export const isInIds = (ids: string[]) => isOneOf("id", ids);

/** One variant with the option is sufficient. */
function toTargetQuery(target: RuleTarget): Query {
  switch (target.by) {
    case "id":
      return isInIds(target.values);
    case "available":
      return { term: { available: { value: target.value } } };
    case "option":
      return isOneOf("every.options", pairsOf(target));
    case "collection":
      return inNested("collections", [isOneOf("collections.id", target.values)]);
    default:
      return toProductQuery(target);
  }
}

export const keyOf = (one: Countable | Filter | Exclude<RuleTarget, { by: "id" }>) =>
  "name" in one ? `${one.by} ${one.name}` : one.by;

/** Makes one query for all values of a filter, because a search with many queries is slow. */
export function targetQueries(targets: RuleTarget[]): Query[] {
  const byFilter = Map.groupBy(targets, (target) => {
    if (target.by === "available") return `available ${target.value}`;
    return target.by === "id" ? "id" : keyOf(target);
  });
  return [...byFilter.values()].flatMap((same) => {
    const [first] = same;
    if (!first) return [];
    if (first.by === "available") return toTargetQuery(first);
    const values = same.flatMap((target) => ("values" in target ? target.values : []));
    return toTargetQuery({ ...first, values: [...new Set(values)] });
  });
}

/** A group also has the products whose value is its name. */
export const valuesOf = ({ value, values }: FilterGroups["groups"][number]) => [value, ...values];

/** Replaces the name of each group by its values. */
export function expandGroups(filters: readonly Filter[], all: readonly FilterGroups[]): Filter[] {
  return filters.map((filter) => {
    const groups = all.find((one) => keyOf(one.filter) === keyOf(filter))?.groups;
    if (!groups || !("values" in filter)) return filter;
    const values = filter.values.flatMap((value) => {
      const group = groups.find((group) => group.value === value);
      return group ? valuesOf(group) : value;
    });
    return { ...filter, values: [...new Set(values)] };
  });
}

export function splitFilters(filters: readonly Filter[]) {
  const variant: VariantFilters = { options: [], available: false };
  const product: Query[] = [];
  for (const filter of filters) {
    if (filter.by === "option") variant.options.push(filter);
    else if (filter.by === "price") variant.price = filter;
    else if (filter.by === "available") variant.available = true;
    else product.push(toProductQuery(filter));
  }
  return { variant, product };
}

/** What each document in `variants` must have. */
export const variantQueries = (
  { options, price, available }: VariantFilters,
  market: string,
): Query[] => [
  ...options.map((option) => isOneOf("variants.options", pairsOf(option))),
  ...(available ? [{ term: { "variants.available": { value: true } } }] : []),
  ...(price ? [inRange(`variants.prices.${toField(market)}`, price)] : []),
];

/** What a document must have where `scope` is the path of its values. */
export const valueQueries = (
  { options, price }: Pick<VariantFilters, "options" | "price">,
  market: string,
  scope: string,
): Query[] => [
  ...options.map((option) => isOneOf(`${scope}.options`, pairsOf(option))),
  ...(price ? [inRange(`${scope}.prices.${toField(market)}`, price)] : []),
];

/**
 * The products with a variant that matches all of the filters. The simplest level of the document
 * that can answer is the fastest.
 */
export function anyVariantQueries(filters: VariantFilters, market: string): Query[] {
  const count = countOf(filters);
  const scope = scopeOf(filters);
  const [first, ...options] = filters.options;
  if (count === 0) return filters.available ? [{ term: { available: { value: true } } }] : [];
  if (count === 1) return valueQueries(filters, market, scope);
  const inVariants = inNested("variants", variantQueries(filters, market));
  if (count > 2 || !first) return [inVariants];
  const inChoices = inNested("choices", [
    isOneOf("choices.option", pairsOf(first)),
    ...valueQueries({ options, price: filters.price }, market, `choices.${scope}`),
  ]);
  return [{ bool: { should: [inChoices, allOf([MANY_CHOICES, inVariants])] } }];
}

/** A product must match each of the queries. */
export function filterQueries(filters: readonly Filter[], market: string): Query[] {
  const { variant, product } = splitFilters(filters);
  return [...product, ...anyVariantQueries(variant, market)];
}
