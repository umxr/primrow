import type { Collection, Rule, StoreId } from "@primrow/core";
import type { ListRules, RuleMark } from "@primrow/search";
import { expect, it, vi } from "vitest";
import { createMerchandisedOrder } from "./merchandised-order.ts";
import { createTurns, limitsFor } from "./turns.ts";

const STORE = "store" as StoreId;
const names = (count: number) => Array.from({ length: count }, (_, index) => `p${index}`);

/** The engine knows only targets that are IDs. */
function create(productIds: string[] | undefined, rules: Rule[]) {
  const markRules = vi.fn(async (_: StoreId, query: { ids: string[]; rules: ListRules }) => {
    const { ids, rules } = query;
    const has = (targets: ListRules["bury"], id: string) =>
      targets.some((target) => target.by === "id" && target.values.includes(id));
    return new Map(
      ids.flatMap((id): [string, RuleMark][] => {
        if (rules.pin.includes(id)) return [[id, "pin"]];
        if (has(rules.bury, id)) return [[id, "bury"]];
        return has(rules.boost, id) ? [[id, "boost"]] : [];
      }),
    );
  });
  const readNewer = vi.fn(async (_: StoreId, __: string, known?: number) =>
    known === 1 ? { version: 1 } : { version: 1, content: { rules } },
  );
  const collection = productIds && ({ productIds } as Collection);
  const orderOf = createMerchandisedOrder({
    catalog: {
      forStore: () => ({ readCollectionForMerchant: async () => collection }) as never,
    },
    ruleSets: { readNewer },
    engine: { markRules },
    turns: createTurns(limitsFor(4), 1000),
  });
  return { order: (id = "c") => orderOf(STORE, id), markRules };
}

it("puts pinned products first, then boosted, normal, buried and hidden ones", async () => {
  const { order } = create(names(8), [
    {
      collections: ["c"],
      pin: ["p5", "p1", "unknown", "p7"],
      boost: [{ products: ["p6", "p3", "p0"] }],
      bury: [{ products: ["p0", "p1"] }],
      hide: [{ products: ["p7", "p2"] }],
    },
  ]);
  expect(await order()).toEqual(["p5", "p1", "p3", "p6", "p4", "p0", "p2", "p7"]);
  expect(await order(), "with the known rules").toEqual(await order());
});

it("keeps the order of the merchant without a rule for the collection", async () => {
  const { order, markRules } = create(names(3), [
    { collections: ["other"], pin: ["p2"] },
    { collections: ["c"], pin: ["p2"], endsAt: "2020-01-01T00:00:00Z" },
  ]);
  expect(await order()).toEqual(names(3));
  expect(markRules).not.toHaveBeenCalled();
  expect(await create(undefined, []).order()).toBeUndefined();
});

it("asks the engine for a large collection in parts", async () => {
  const last = "p2499";
  const { order, markRules } = create(names(2500), [
    { collections: ["c"], boost: [{ products: [last] }] },
  ]);
  expect(await order()).toEqual([last, ...names(2499)]);
  expect(markRules.mock.calls.every(([, { ids }]) => ids.length <= 1000)).toBe(true);
});
