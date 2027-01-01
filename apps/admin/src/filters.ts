import type { Preview } from "./list.ts";
import { formatPrice } from "./money.ts";
import { AVAILABILITY } from "./rules.ts";
import { PageRefusal } from "./server.ts";

/** Values that a shopper sees as one value. */
export interface Group {
  value: string;
  /** The names in other languages. */
  labels?: Record<string, string>;
  values: string[];
}
export interface StoreFilter {
  name: string;
  groups?: Group[];
}

const LABELS: Record<string, string> = {
  vendor: "Vendor",
  type: "Type",
  tag: "Tag",
  available: "Availability",
  price: "Price",
};
/** Tells the name of a filter in the words of a merchant. "option.Color" is only "Color". */
export function labelOf(name: string) {
  const label = LABELS[name] ?? name.slice(name.indexOf(".") + 1);
  return name.startsWith("number.") ? `${label} (range)` : label;
}
export const kindOf = (name: string) => {
  if (name.startsWith("option.")) return "Options";
  return Object.hasOwn(LABELS, name) ? "All products" : "Metafields";
};
/** The other filters have only numbers, or only two values. */
export const canGroup = (name: string) => !/^(available|price|number\..*)$/s.test(name);

export function moveFilter(all: StoreFilter[], name: string, step: -1 | 1) {
  const from = all.findIndex((filter) => filter.name === name);
  const [one, other] = [all[from], all[from + step]];
  return one && other ? all.with(from, other).with(from + step, one) : all;
}

/** Without a group, the filter has no list of groups. */
export function changeGroups(
  all: StoreFilter[],
  name: string,
  edit: (groups: Group[]) => Group[],
): StoreFilter[] {
  if (!all.some((filter) => filter.name === name)) {
    throw new PageRefusal(
      `The filter “${labelOf(name)}” is not there now, so nothing changed. Look at the new draft.`,
    );
  }
  return all.map((filter) => {
    if (filter.name !== name) return filter;
    const groups = edit(filter.groups ?? []);
    return groups.length > 0 ? { name, groups } : { name };
  });
}

/** The place of a group can change before the server has the change, so its name selects it. */
export function changeGroup(groups: Group[], value: string, edit: (group: Group) => Group) {
  if (!groups.some((group) => group.value === value)) {
    throw new PageRefusal(
      `The group “${value}” is not there now, so nothing changed. Look at the new draft.`,
    );
  }
  return groups.map((group) => (group.value === value ? edit(group) : group));
}

const MAX_SHOWN = 20;
type Counted = NonNullable<Preview["filters"]>[number];

/** The values of a filter, as the shoppers see them. The currency is that of the prices. */
export function describeValues({ filter, values, min, max }: Counted, currency: string): string[] {
  if (!values) {
    if (min === undefined || max === undefined) return [];
    const show = (limit: number) =>
      filter === "filter.price" ? formatPrice(limit, currency) : String(limit);
    return [`From ${show(min)} to ${show(max)}`];
  }
  const names = filter === "filter.available" ? AVAILABILITY : {};
  const texts = values
    .slice(0, MAX_SHOWN)
    .map(({ value, label, count }) => `${names[value] ?? label} (${count})`);
  const more = values.length - MAX_SHOWN;
  return more > 0 ? [...texts, `and ${more} more`] : texts;
}
