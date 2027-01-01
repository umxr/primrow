import type { PlanUse, StoreId } from "@primrow/core";
import type { StopWithoutPlan } from "@primrow/shopify";
import { isPresent, type StoreState } from "./store-states.ts";

const UNITS = [
  ["days", 86_400],
  ["h", 3600],
  ["min", 60],
  ["s", 1],
] as const;

/** Uses the largest unit that gives 2 or more, such as "90 min" and "2 h". */
function formatAge(seconds: number | null): string {
  if (seconds === null) return "-";
  const [unit, size] = UNITS.find(([, size]) => seconds >= 2 * size) ?? ["s", 1];
  return `${Math.floor(seconds / size)} ${unit}`;
}

/** The number that is nearer to its maximum. Only a store above its plan has more than 100%. */
function formatPlan(plan: PlanUse | undefined, stop: StopWithoutPlan | undefined): string {
  if (stop?.isStopped) return "none (stopped)";
  if (stop) return `none (stops ${stop.at.toISOString().slice(0, 10)})`;
  if (!plan) return "-";
  const { name, products, maxProducts, searches, maxSearches } = plan;
  const percent = Math.max((products * 100) / maxProducts, (searches * 100) / maxSearches);
  return `${name} ${percent > 100 ? Math.ceil(percent) : Math.floor(percent)}%`;
}

const HEADER = ["STATE", "STORE", "SHOP", "IMPORT", "OLDEST CHANGE", "COMPARED", "INDEX"];

function toCells({ id, shop, oldestChange, index, problems }: StoreState): string[] {
  const reason = shop?.reason ? ` (${shop.reason})` : "";
  return [
    problems.some(isPresent) ? "problem" : "good",
    id,
    shop?.domain ?? "-",
    shop ? shop.import + reason : "-",
    formatAge(oldestChange),
    formatAge(shop?.lastComparison ?? null),
    index ?? "unknown",
  ];
}

/**
 * For the terminal of the operator only, because it has the domains of the shops. A store above its plan
 * has no problem, because its search operates. A store without a plan also has none, because its merchant
 * decides about it.
 */
export function formatStores(
  stores: readonly StoreState[],
  plans: ReadonlyMap<StoreId, PlanUse> = new Map(),
  stops: ReadonlyMap<StoreId, StopWithoutPlan> = new Map(),
): string {
  if (stores.length === 0) return "This server has no store";
  const isBad = ({ problems }: StoreState) => Number(problems.some(isPresent));
  const sorted = stores.toSorted((a, b) => isBad(b) - isBad(a) || (a.id < b.id ? -1 : 1));
  // Most servers have no plans.
  const hasPlans = plans.size + stops.size > 0;
  const header = hasPlans ? [...HEADER, "PLAN"] : HEADER;
  const rows = [
    header,
    ...sorted.map((one) => [
      ...toCells(one),
      ...(hasPlans ? [formatPlan(plans.get(one.id), stops.get(one.id))] : []),
    ]),
  ];
  const widths = header.map((_, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  const table = rows.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd(),
  );
  const problems = sorted.flatMap(({ id, problems }) =>
    problems
      .filter(isPresent)
      .flatMap(({ text, firstStep }) => ["", `${id}: ${text}`, `  First step: ${firstStep}`]),
  );
  return [...table, ...problems].join("\n");
}
