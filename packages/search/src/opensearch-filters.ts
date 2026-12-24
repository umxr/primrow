import { marketField, pair } from "./document.ts";
import type { Filter, Range } from "./engine.ts";
import type { Query } from "./opensearch-words.ts";

const FIELDS = { vendor: "vendor", productType: "productType", tag: "tags" } as const;

const isAboutVariants = ({ by }: Filter) => by === "option" || by === "price" || by === "available";
const pairs = ({ name, values }: { name: string; values: string[] }) =>
  values.map((value) => pair(name, value));
const inRange = (field: string, { min, max }: Range): Query => ({
  range: {
    [field]: { ...(min !== undefined && { gte: min }), ...(max !== undefined && { lte: max }) },
  },
});
/** One nested document must match all of the queries. */
const nested = (path: string, filter: Query[]): Query => ({
  nested: { path, score_mode: "none", query: { bool: { filter } } },
});

/** The variant fields of a product have the same names as those of one variant after `prefix`. */
function toQuery(filter: Filter, market: string, prefix: "" | "variants." = ""): Query {
  switch (filter.by) {
    case "vendor":
    case "productType":
    case "tag":
      return { terms: { [FIELDS[filter.by]]: filter.values } };
    case "metafield":
      return { terms: { metafields: pairs(filter) } };
    case "number":
      return nested("numbers", [
        { term: { "numbers.key": { value: filter.name } } },
        inRange("numbers.value", filter),
      ]);
    case "option":
      return { terms: { [`${prefix}options`]: pairs(filter) } };
    case "available":
      return { term: { [`${prefix}available`]: { value: true } } };
    case "price":
      return inRange(`variants.prices.${marketField(market)}`, filter);
  }
}

/** A product must match each of the queries. */
export function filterQueries(filters: readonly Filter[], market: string): Query[] {
  const { variant = [], product = [] } = Object.groupBy(filters, (filter) =>
    isAboutVariants(filter) ? "variant" : "product",
  );
  // The product has the options of all its variants, so one filter needs no nested search. It does
  // not have all of the prices.
  const isFlat = variant.length === 1 && variant[0]?.by !== "price";
  const toProductQuery = (filter: Filter) => toQuery(filter, market);
  return [
    ...product.map(toProductQuery),
    ...(isFlat ? variant.map(toProductQuery) : []),
    ...(!isFlat && variant.length > 0
      ? [
          nested(
            "variants",
            variant.map((filter) => toQuery(filter, market, "variants.")),
          ),
        ]
      : []),
  ];
}
