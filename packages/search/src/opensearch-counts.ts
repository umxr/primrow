import type { API } from "@opensearch-project/opensearch";
import type { Locale, ValueGroup } from "@primrow/core";
import { labelStart, pair, toField } from "./document.ts";
import {
  type Countable,
  type Filter,
  type FilterCounts,
  type FilterGroups,
  MAX_COUNTED_VALUES,
} from "./engine.ts";
import {
  allOf,
  anyVariantQueries,
  countOf,
  expandGroups,
  filterQueries,
  inRange,
  keyOf,
  MANY_CHOICES,
  scopeOf,
  splitFilters,
  type VariantFilters,
  valueQueries,
  valuesOf,
  variantQueries,
} from "./opensearch-filters.ts";
import type { Query } from "./opensearch-words.ts";

type Body = API.Search_RequestBody;
/** The types of the client do not know the field of a count. */
type Aggregation = Record<string, unknown>;
type Aggregations = Record<string, Aggregation>;
const countBody = (query: Query, aggs: Aggregations): Body => ({
  size: 0,
  track_total_hits: false,
  query,
  aggs: aggs as Body["aggs"] & {},
});

/** The parts of an answer of the engine that this file reads. */
interface Answer {
  doc_count?: number;
  /** For "min" and "max". */
  value?: number | null;
  buckets?: { key: string; doc_count: number; products?: { doc_count: number } }[];
  [name: string]: unknown;
}
export type Answers = Record<string, Answer>;
type Counts = Map<string, number>;

/**
 * The engine searches parts of an index at the same time, and each part gives only `shard_size`
 * values. With a lower number, the sum misses products.
 */
const ALL_VALUES = { size: 10_000, shard_size: 10_000 };
/** The longest pattern that the engine accepts. */
const MAX_PATTERN = 1000;

const VALUE_FIELDS = { vendor: "vendor", productType: "productType", tag: "tags" } as const;

/** Gives only the values with one of these starts, or all when the names are too long. */
function startsWith(starts: string[]) {
  const escaped = starts.map((start) => start.replaceAll(/[^\p{L}\p{N}]/gu, "\\$&"));
  const include = `(${escaped.join("|")}).*`;
  return include.length <= MAX_PATTERN ? { include } : undefined;
}

const inFound = (found: Query[], aggs: Aggregations): Aggregation => ({
  filter: allOf(found),
  aggs,
});
/** Counts in the nested documents that match all of the queries. */
const inNested = (path: string, found: Query[], aggs: Aggregations): Aggregation => ({
  nested: { path },
  aggs: { found: inFound(found, aggs) },
});
const terms = (field: string, more: object): Aggregation => ({ terms: { field, ...more } });
const limitsOf = (field: string): Aggregations => ({
  min: { min: { field } },
  max: { max: { field } },
});

/** Counts two groups of products in different ways. No product is in both groups. */
const inParts = (
  first: { products: Query[]; count: Aggregation },
  second: { products: Query[]; count: Aggregation },
): Aggregation =>
  inFound([], {
    first: inFound(first.products, { count: first.count }),
    second: inFound(second.products, { count: second.count }),
  });

/**
 * Counts the option values of the variants that match all of the filters. `only` tells which values
 * the engine counts.
 */
function optionCounts(
  filters: VariantFilters,
  market: string,
  only: { include: string | string[] } | undefined,
): Aggregation {
  const all = { ...ALL_VALUES, ...only };
  const scope = scopeOf(filters);
  const count = countOf(filters);
  const { price, ...others } = filters;
  const inVariants = inNested("variants", variantQueries(filters, market), {
    values: {
      ...terms("variants.options", all),
      // A product counts one time, also when many of its variants have the value.
      aggs: { products: { reverse_nested: {} } },
    },
  });
  const unsplit = (): Aggregation => {
    if (count === 0) return inFound([], { values: terms(`${scope}.options`, all) });
    if (count > 1) return inVariants;
    const found = valueQueries(filters, market, `choices.${scope}`);
    const inChoices = inNested("choices", found, { values: terms("choices.option", all) });
    return inParts(
      { products: [], count: inChoices },
      { products: [MANY_CHOICES], count: inVariants },
    );
  };
  if (!price) return unsplit();
  // Most products have all prices in the range or none. They need no test of each price, and the
  // engine is then two times faster.
  const isInside = ["lowest", "highest"].map((limit) =>
    inRange(`${scope}.${limit}.${toField(market)}`, price),
  );
  return inParts(
    { products: isInside, count: optionCounts(others, market, only) },
    { products: [{ bool: { must_not: [allOf(isInside)] } }], count: unsplit() },
  );
}

/** The lowest and the highest price of the variants that match all of the filters. */
function priceLimits(filters: VariantFilters, market: string): Aggregation {
  const scope = scopeOf(filters);
  const prices = `prices.${toField(market)}`;
  const [option] = filters.options;
  if (!option) return inFound([], limitsOf(`${scope}.${prices}`));
  const inVariants = inNested(
    "variants",
    variantQueries(filters, market),
    limitsOf(`variants.${prices}`),
  );
  if (filters.options.length > 1) return inVariants;
  const values = option.values.map((value) => pair(option.name, value));
  const found: Query[] = [{ terms: { "choices.option": values } }];
  const inChoices = inNested("choices", found, limitsOf(`choices.${scope}.${prices}`));
  return inParts(
    { products: [], count: inChoices },
    { products: [MANY_CHOICES], count: inVariants },
  );
}

const valueField = (one: Countable) => {
  if (one.by === "metafield") return `metafields.${toField(one.name)}`;
  return one.by === "vendor" || one.by === "productType" || one.by === "tag"
    ? VALUE_FIELDS[one.by]
    : undefined;
};

function readBuckets({ buckets = [] }: Answer = {}): Counts {
  return new Map(
    buckets.map(({ key, doc_count, products }) => [key, products?.doc_count ?? doc_count]),
  );
}
/** The answers of all groups of `inParts`. */
function partsOf(answer: Answer): Answers[] {
  const { first, second } = answer as unknown as Record<string, { count: Answer } | undefined>;
  if (first && second) return [first, second].flatMap(({ count }) => partsOf(count));
  return [(answer.found ?? answer) as Answers];
}

function readOptions(answer: Answer): Counts {
  const counts: Counts = new Map();
  for (const { values } of partsOf(answer)) {
    for (const [value, count] of readBuckets(values)) {
      counts.set(value, (counts.get(value) ?? 0) + count);
    }
  }
  return counts;
}

/** An option can have more values than `ALL_VALUES`. The answer then has only some of them. */
const isFull = (answer: Answer) =>
  partsOf(answer).some(({ values }) => readBuckets(values).size >= ALL_VALUES.size);

/** The nested documents of the engine have a different order, and a selected value is never absent. */
function toValues(counts: Counts, selected: string[]): Pick<FilterCounts, "values"> {
  const sorted = [...counts]
    .filter(([, count]) => count > 0)
    .sort(([a, countOfA], [b, countOfB]) => countOfB - countOfA || (a < b ? -1 : 1));
  const top = sorted.slice(0, MAX_COUNTED_VALUES).map(([value]) => value);
  // A shopper can select one value two times.
  const values = [...new Set([...top, ...selected])];
  return {
    values: values.map((value) => ({ value, label: value, count: counts.get(value) ?? 0 })),
  };
}

function readRange(answer: Answer): FilterCounts {
  const limits = partsOf(answer).flatMap(({ min, max }) => [min?.value, max?.value]);
  const numbers = limits.filter((limit) => typeof limit === "number");
  return numbers.length > 0
    ? { range: { min: Math.min(...numbers), max: Math.max(...numbers) } }
    : {};
}

/** What one answer tells about one filter. */
interface Found {
  /** The place of the filter in `counts`. */
  place: number;
  range?: FilterCounts;
  values?: Counts;
  groups?: Counts;
}
interface CountSearch {
  body: Body;
  /** One more search, when the first answer does not have all values. */
  more?(answers: Answers): Body | undefined;
  read(answers: Answers): Found[];
}

/** More groups in one search make the other searches of the engine wait too long. */
const GROUPS_IN_SEARCH = 20;
/** A product has only one of these values, so the sum of the values of a group is correct. */
const hasOneValue = (one: Countable) => one.by === "vendor" || one.by === "productType";

/** Adds the products of the values of each group. */
function sumGroups(groups: ValueGroup[], counts: Counts): Counts {
  const sumOf = (group: ValueGroup) =>
    [...new Set(valuesOf(group))].reduce((sum, value) => sum + (counts.get(value) ?? 0), 0);
  return new Map(groups.map((group) => [group.value, sumOf(group)]));
}

export interface CountQuery {
  /** The products of the list, without the filters. */
  list: Query[];
  filters: readonly Filter[];
  market: string;
  counts: readonly Countable[];
  groups: readonly FilterGroups[];
}

/**
 * Gives the values of each filter in `counts`, in this order. `find` makes one search of the engine.
 *
 * One search counts all filters without a selected value. Each filter with a selected value needs
 * its own search, because its own values do not change its counts. The list is a different search,
 * because the engine keeps only an answer without products for the next shopper.
 *
 * A product can have two values of a group, such as two colors. The sum of the values is then wrong,
 * and the engine must count the products of each group.
 */
export async function countFilters(
  { list, filters, market, counts, groups }: CountQuery,
  find: (body: Body) => Promise<Answers>,
): Promise<FilterCounts[]> {
  const expanded = expandGroups(filters, groups);
  const places = counts.map((one, place) => {
    const isSame = (filter: Filter) => keyOf(filter) === keyOf(one);
    const own = filters.find(isSame);
    return {
      one,
      place,
      isSelected: own !== undefined,
      /** The values in the words of the shopper. */
      selected: own && "values" in own ? own.values : own?.by === "available" ? ["true"] : [],
      others: expanded.filter((filter) => !isSame(filter)),
      groups: groups.find(({ filter }) => keyOf(filter) === keyOf(one))?.groups ?? [],
    };
  });
  type Place = (typeof places)[number];

  function valueSearch(counted: Place[], others: Filter[]): CountSearch {
    const { variant, product } = splitFilters(others);
    const names = counted.flatMap(({ one }) => (one.by === "option" ? [one.name] : []));
    const aggs: Aggregations = {};
    if (names.length > 0) {
      aggs.options = optionCounts(variant, market, startsWith(names.map((name) => pair(name, ""))));
    }
    for (const { one, place, selected, groups } of counted) {
      const field = valueField(one);
      if (field) {
        // The answer loses the values of the groups later.
        const size = MAX_COUNTED_VALUES + groups.flatMap(valuesOf).length;
        aggs[place] = terms(field, { size, shard_size: 10_000 });
      }
      if (field && selected.length > 0) {
        aggs[`selected ${place}`] = terms(field, { size: selected.length, include: selected });
      }
      if (field && groups.length > 0 && hasOneValue(one)) {
        const include = [...new Set(groups.flatMap(valuesOf))];
        aggs[`grouped ${place}`] = terms(field, { size: include.length, include });
      }
      if (one.by === "price") aggs[place] = priceLimits(variant, market);
      if (one.by === "number") aggs[place] = inFound([], limitsOf(`numbers.${toField(one.name)}`));
      if (one.by === "available") {
        aggs[place] = inFound(anyVariantQueries({ ...variant, available: true }, market), {});
      }
    }
    const query = allOf([...list, ...product, ...anyVariantQueries(variant, market)]);
    return {
      body: countBody(query, aggs),
      more({ options }) {
        const include = counted.flatMap(({ one, selected }) =>
          one.by === "option" ? selected.map((value) => pair(one.name, value)) : [],
        );
        if (include.length === 0 || !options || !isFull(options)) return undefined;
        return countBody(query, { "selected options": optionCounts(variant, market, { include }) });
      },
      read(answers) {
        const options = [answers.options, answers["selected options"]].flatMap((answer) =>
          answer ? [...readOptions(answer)] : [],
        );
        return counted.map(({ one, place, groups }): Found => {
          const answer = answers[place] ?? {};
          if (one.by === "price" || one.by === "number") return { place, range: readRange(answer) };
          if (one.by === "available") {
            return { place, values: new Map([["true", answer.doc_count ?? 0]]) };
          }
          if (one.by === "option") {
            const start = pair(one.name, "");
            const found = options.filter(([option]) => option.startsWith(start));
            const values = found.map(([option, count]) => [option.slice(start.length), count]);
            return { place, values: new Map(values as [string, number][]) };
          }
          const found = [...readBuckets(answer), ...readBuckets(answers[`selected ${place}`])];
          const grouped = answers[`grouped ${place}`];
          return {
            place,
            values: new Map(found),
            ...(grouped && { groups: sumGroups(groups, readBuckets(grouped)) }),
          };
        });
      },
    };
  }

  /** Counts the products of some groups of one filter. */
  function groupSearch({ one, place, others }: Place, groups: ValueGroup[]): CountSearch {
    const { variant, product } = splitFilters(others);
    const filters = groups.map((group) => {
      const own = { ...one, values: valuesOf(group) } as Filter;
      // The same variant must have a value of the group and match the other filters.
      return allOf(
        own.by === "option"
          ? anyVariantQueries({ ...variant, options: [...variant.options, own] }, market)
          : filterQueries([own], market),
      );
    });
    const query = allOf([...list, ...product, ...anyVariantQueries(variant, market)]);
    return {
      body: countBody(query, { groups: { filters: { filters } } }),
      read({ groups: { buckets = [] } = {} }) {
        const counts = groups.map(({ value }, index): [string, number] => [
          value,
          buckets[index]?.doc_count ?? 0,
        ]);
        return [{ place, groups: new Map(counts) }];
      },
    };
  }
  function groupSearches(one: Place): CountSearch[] {
    if (hasOneValue(one.one)) return [];
    const searches: CountSearch[] = [];
    for (let start = 0; start < one.groups.length; start += GROUPS_IN_SEARCH) {
      searches.push(groupSearch(one, one.groups.slice(start, start + GROUPS_IN_SEARCH)));
    }
    return searches;
  }

  const free = places.filter(({ isSelected }) => !isSelected);
  const searches = [
    ...(free.length > 0 ? [valueSearch(free, expanded)] : []),
    ...places.filter(({ isSelected }) => isSelected).map((one) => valueSearch([one], one.others)),
    ...places.flatMap(groupSearches),
  ];
  const found = await Promise.all(
    searches.map(async ({ body, more, read }) => {
      const answers = await find(body);
      const next = more?.(answers);
      return read(next ? { ...answers, ...(await find(next)) } : answers);
    }),
  );
  return places.map(({ place, selected, groups }) => {
    const own = found.flat().filter((one) => one.place === place);
    const range = own.find(({ range }) => range)?.range;
    if (range) return range;
    const grouped = new Set(groups.flatMap(({ values }) => values));
    const single = own
      .flatMap(({ values = [] }) => [...values])
      .filter(([value]) => !grouped.has(value) || selected.includes(value));
    // The groups come last, because a value can have the name of its group.
    const all = [...single, ...own.flatMap(({ groups = [] }) => [...groups])];
    return toValues(new Map(all), selected);
  });
}

/** The texts of one filter in one language. The key of the name of an option is undefined. */
export type Labels = Map<string | undefined, string>;

/** The name of a filter in the labels of a document. Absent for a filter without translations. */
export function labelledName(one: Countable): string | undefined {
  if (one.by === "productType") return "type";
  return one.by === "option" || one.by === "metafield" ? `${one.by}.${one.name}` : undefined;
}

/** Finds the texts of a filter. The text that most products have wins. */
export function labelSearch(one: Countable, locale: Locale) {
  const name = labelledName(one);
  if (name === undefined) return undefined;
  const starts = [
    labelStart(name),
    ...(one.by === "option" ? [labelStart("option", one.name)] : []),
  ];
  const only = startsWith(starts);
  if (!only) return undefined;
  const aggs = { labels: terms(`labels.${locale}`, { ...ALL_VALUES, ...only }) };
  return {
    body: countBody({ match_all: {} }, aggs),
    read({ labels }: Answers): Labels {
      const texts: Labels = new Map();
      for (const key of readBuckets(labels).keys()) {
        const [filter, value, text] = JSON.parse(key) as [string, string, string];
        const found = filter === name ? value : undefined;
        if (!texts.has(found)) texts.set(found, text);
      }
      return texts;
    },
  };
}
