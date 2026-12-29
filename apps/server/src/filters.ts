import { z } from "@hono/zod-openapi";
import type { StoreFilter } from "@primrow/core";
import type { Countable, Filter, FilterGroups, Range } from "@primrow/search";
import { createMiddleware } from "hono/factory";
import { isUnique, wellFormed } from "./http.ts";

const MAX_FILTERS = 10;
const MAX_VALUES = 50;
const MAX_COUNTS = 10;
/** The count of all filters that the merchant selected. */
export const OF_STORE = "store";

const MAX_STORE_FILTERS = 25;
const MAX_GROUPS = 50;
/** "count=store" can ask the engine for all of them in one request. */
const MAX_STORE_GROUPS = 100;
/** The groups of one filter have so many values together, because a search can select them all. */
const MAX_GROUPED_VALUES = 500;
export const MAX_FILTERS_BYTES = 200_000;

/** The message names the parameter, and does not repeat its value. */
class FilterError extends Error {
  constructor(name: string, problem: string) {
    super(`${name}: ${problem}`);
  }
}

const isFilter = (name: string) => /^filter/i.test(name);
/** Also finds "Count" and "count[]", but not "country". */
const isCount = (name: string) => /^counts?(?![a-z])/i.test(name);
/** Each store has these filters. */
export const FIXED_FILTERS = ["vendor", "type", "tag", "available", "price"];
const TEXTS = { vendor: "vendor", type: "productType", tag: "tag" } as const;
type RangeFilter = Extract<Filter, Range>;

function readTexts(name: string, values: string[]): string[] {
  if (values.includes("")) throw new FilterError(name, "A value is empty");
  return values;
}

function readNumber(name: string, values: string[], pattern: RegExp): number {
  const [value = ""] = values;
  if (values.length > 1) throw new FilterError(name, "Send only one value");
  // The size of the number also has a limit, because many digits make Infinity.
  if (!pattern.test(value) || !Number.isFinite(Number(value))) {
    throw new FilterError(name, "The value must be a number, such as 10 or 19.90");
  }
  return Number(value);
}

/** Gives one filter for each name, but the two limits of a range are one filter. */
function toFilters(parameters: Record<string, string[]>): Filter[] {
  const filters: Filter[] = [];
  const ranges = new Map<string, RangeFilter>();
  let valueCount = 0;

  function addLimit(name: string, limit: keyof Range, value: number, filter: RangeFilter) {
    const key = name.slice(0, -limit.length);
    const range = ranges.get(key) ?? filter;
    range[limit] = value;
    if (range.min !== undefined && range.max !== undefined && range.min > range.max) {
      throw new FilterError(name, "The lowest value is more than the highest value");
    }
    if (!ranges.has(key)) filters.push(range);
    ranges.set(key, range);
  }

  for (const [name, values] of Object.entries(parameters)) {
    if (!isFilter(name)) continue;
    const [, text] = /^filter\.(vendor|type|tag)$/.exec(name) ?? [];
    const [, by, pairName] = /^filter\.(option|metafield)\.(.+)$/s.exec(name) ?? [];
    const [, priceLimit] = /^filter\.price\.(min|max)$/.exec(name) ?? [];
    // The limit is always the last part, because the key of a metafield can have dots.
    const [, key, limit] = /^filter\.number\.(.+)\.(min|max)$/s.exec(name) ?? [];
    if (text) {
      filters.push({ by: TEXTS[text as keyof typeof TEXTS], values: readTexts(name, values) });
    } else if (pairName) {
      const pair = { name: pairName, values: readTexts(name, values) };
      filters.push({ by: by as "option" | "metafield", ...pair });
    } else if (priceLimit) {
      const value = readNumber(name, values, /^\d+(\.\d+)?$/);
      addLimit(name, priceLimit as keyof Range, value, { by: "price" });
    } else if (key) {
      const value = readNumber(name, values, /^-?\d+(\.\d+)?$/);
      addLimit(name, limit as keyof Range, value, { by: "number", name: key });
    } else if (name === "filter.available") {
      if (values.some((value) => value !== "true")) {
        throw new FilterError(name, "The value can only be true. For all products, do not send it");
      }
      filters.push({ by: "available" });
    } else {
      throw new FilterError(name, "This filter does not exist");
    }
    valueCount += values.length;
    if (filters.length > MAX_FILTERS || valueCount > MAX_VALUES) {
      const limits = `${MAX_FILTERS} filters and ${MAX_VALUES} values`;
      throw new FilterError(name, `A request can have ${limits} at most`);
    }
  }
  return filters;
}

/** A filter that the answer counts, and its name in the address. */
export interface NamedCount {
  filter: string;
  one: Countable;
}

/** Gives undefined for a name without a filter. */
export function toCountable(name: string): Countable | undefined {
  const [, text] = /^(vendor|type|tag)$/.exec(name) ?? [];
  const [, by, pairName] = /^(option|metafield|number)\.(.+)$/s.exec(name) ?? [];
  if (text) return { by: TEXTS[text as keyof typeof TEXTS] };
  if (name === "price" || name === "available") return { by: name };
  return pairName ? { by: by as "option", name: pairName } : undefined;
}

const FILTERS_DESCRIPTION =
  'The filters of the storefront, in this order. A search with "count=store" gives them, and their groups operate in each search';
const filterText = wellFormed(1000);
const Group = z
  .strictObject({
    value: filterText.openapi({
      description:
        "The name of the group, for the address and for the shopper. A product with this value is also in the group",
      example: "Blue",
    }),
    labels: z
      .record(z.string().min(1).max(35), filterText)
      .optional()
      .openapi({ description: "The names in other languages", example: { fr: "Bleu" } }),
    values: z
      .array(filterText)
      .min(1)
      .openapi({
        description: "The exact values, in the default language of the store",
        example: ["Navy", "Sky"],
      }),
  })
  .openapi("FilterGroup");
export const OneStoreFilter = z
  .strictObject({
    name: wellFormed(300)
      .refine((name) => toCountable(name) !== undefined, "This filter does not exist")
      .openapi({
        description:
          "vendor, type, tag, available, price, option.<name>, metafield.<key> or number.<key>",
        example: "option.Color",
      }),
    groups: z
      .array(Group)
      .max(MAX_GROUPS, `A filter can have ${MAX_GROUPS} groups at most`)
      .refine((groups) => isUnique(groups.map(({ value }) => value)), "Two groups have one name")
      .refine(
        (groups) => groups.flatMap(({ values }) => values).length <= MAX_GROUPED_VALUES,
        `The groups of a filter can have ${MAX_GROUPED_VALUES} values together at most`,
      )
      .optional(),
  })
  .refine(({ name, groups }) => !groups || !/^(available|price|number\..*)$/s.test(name), {
    path: ["groups"],
    message: "This filter has no values for a group",
  })
  .openapi("StoreFilter");
/** For the answers. */
export const allStoreFilters = z
  .array(OneStoreFilter)
  .max(MAX_STORE_FILTERS)
  .refine((filters) => isUnique(filters.map(({ name }) => name)), "Two filters have one name")
  .refine(
    (filters) => filters.flatMap(({ groups = [] }) => groups).length <= MAX_STORE_GROUPS,
    `A store can have ${MAX_STORE_GROUPS} groups at most`,
  )
  .openapi({ description: FILTERS_DESCRIPTION });

/** Correct filters have five levels with this list. JSON.stringify stops with an error when there are thousands. */
const MAX_LEVELS = 10;
const isDeeper = (content: unknown, levels: number): boolean =>
  typeof content === "object" &&
  content !== null &&
  (levels === 0 || Object.values(content).some((part) => isDeeper(part, levels - 1)));

/** Without the white space that a program can send. */
export const sizeOf = (content: unknown) => Buffer.byteLength(JSON.stringify(content));
/** For the requests. */
export const newStoreFilters = z
  .array(z.unknown())
  .max(MAX_STORE_FILTERS)
  .refine((filters) => !isDeeper(filters, MAX_LEVELS), {
    message: "The filters have too many levels",
    abort: true,
  })
  .refine(
    (filters) => sizeOf(filters) <= MAX_FILTERS_BYTES,
    `The filters can have ${MAX_FILTERS_BYTES / 1000} kB at most`,
  )
  .pipe(allStoreFilters)
  .openapi({
    type: "array",
    maxItems: MAX_STORE_FILTERS,
    items: { $ref: "#/components/schemas/StoreFilter" },
    description: `${FILTERS_DESCRIPTION}. Without this list, the filters of the draft operate. An empty list means no filters`,
  });

/** Checks the names. The filters of the store replace the name "store" later. */
function readCounts(all: string[] = []): string[] {
  const names = [...new Set(all)];
  if (names.some((name) => name !== OF_STORE && !toCountable(name))) {
    throw new FilterError("count", "This filter does not exist");
  }
  if (names.length > MAX_COUNTS) {
    throw new FilterError("count", `A request can count ${MAX_COUNTS} filters at most`);
  }
  return names;
}

/** Puts the filters of the store into the search. */
export function useStoreFilters(counts: string[], ofStore: StoreFilter[]) {
  const names = counts.flatMap((name) =>
    name === OF_STORE ? ofStore.map(({ name }) => name) : [name],
  );
  return {
    counts: [...new Set(names)].flatMap((name): NamedCount[] => {
      const one = toCountable(name);
      return one ? [{ filter: `filter.${name}`, one }] : [];
    }),
    groups: ofStore.flatMap(({ name, groups }): FilterGroups[] => {
      const filter = toCountable(name);
      return filter && groups ? [{ filter, groups }] : [];
    }),
  };
}

/**
 * Reads the filters of the address. It refuses each name that starts with "filter" and that it does
 * not know, because a typing error must not show all products.
 */
export const readFilters = createMiddleware<{
  Variables: { filters: Filter[]; counts: string[] };
}>(async (c, next) => {
  try {
    const parameters = c.req.queries() as Record<string, string[]>;
    if (Object.keys(parameters).some((name) => isCount(name) && name !== "count")) {
      throw new FilterError("count", "Write the name of this parameter without other characters");
    }
    c.set("filters", toFilters(parameters));
    c.set("counts", readCounts(parameters.count));
  } catch (error) {
    if (error instanceof FilterError) return c.json({ error: error.message }, 400);
    throw error;
  }
  return next();
});

/** For an endpoint without filters. */
export const refuseFilters = createMiddleware<object>(async (c, next) => {
  const name = Object.keys(c.req.queries()).find((name) => isFilter(name) || isCount(name));
  return name ? c.json({ error: `${name}: This endpoint has no filters` }, 400) : next();
});

const texts = { type: "array" as const, items: { type: "string" as const } };
const number = { type: "number" as const };
const price = { ...number, minimum: 0 };
const yes = { type: "boolean" as const, enum: [true] };
const inAddress = <T>(name: string, description: string, schema: T) => ({
  name,
  in: "query" as const,
  description,
  schema,
});
/** The description of all filters for the API. */
export const filterParameters = [
  {
    ...inAddress(
      "count",
      `The filters whose values the answer has, with the number of products: vendor, type, tag, available, price, option.<name>, metafield.<key> and number.<key>. ${MAX_COUNTS} at most. "store" means all filters that the merchant selected, in their order`,
      { ...texts, maxItems: MAX_COUNTS },
    ),
    example: ["vendor", "option.Color", "price"],
  },
  inAddress("filter.vendor", "One of these vendors", texts),
  inAddress("filter.type", "One of these product types", texts),
  inAddress("filter.tag", "One of these tags", texts),
  inAddress("filter.available", "Only products that a shopper can buy", yes),
  inAddress("filter.price.min", "The lowest price, in the market", price),
  inAddress("filter.price.max", "The highest price, in the market", price),
  {
    ...inAddress(
      "filters",
      "The filters with a name of the merchant: filter.option.<name>, filter.metafield.<key>, filter.number.<key>.min and filter.number.<key>.max",
      {
        type: "object" as const,
        patternProperties: { "^filter\\.number\\.": number },
        additionalProperties: texts,
      },
    ),
    // Each property is a parameter with its own name, and "filters" is not in the address.
    style: "form" as const,
    explode: true,
    example: { "filter.option.Color": ["Red", "Blue"], "filter.number.custom.weight.max": 200 },
  },
];

export const FILTER_RULES = `Repeat a filter to accept more than one value. A product must match all different filters, and one variant must match all filters for options, price and availability. The values are in the default language of the store. You can use ${MAX_FILTERS} filters and ${MAX_VALUES} values.`;
