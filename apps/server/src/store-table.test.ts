import type { StoreId } from "@primrow/core";
import { expect, it } from "vitest";
import type { StoreState } from "./store-states.ts";
import { formatStores } from "./store-table.ts";

const id = "00000000-0000-4000-8000-000000000001" as StoreId;
const store: StoreState = { id, oldestChange: null, index: "ready", problems: [] };

it("shows a store without a plan as a good store", () => {
  const at = new Date("2040-01-11T09:00:00Z");
  const lines = (isStopped: boolean) =>
    formatStores([store], new Map(), new Map([[id, { at, isStopped }]])).split("\n");
  expect(lines(true)).toEqual([
    expect.stringMatching(/ PLAN$/),
    expect.stringMatching(/^good .* none \(stopped\)$/),
  ]);
  expect(lines(false)[1]).toMatch(/^good .* none \(stops 2040-01-11\)$/);
});

it.each([
  [1999, 0, "99%"],
  [2000, 0, "100%"],
  [2001, 0, "101%"],
  [1000, 9999, "99%"],
  [1000, 10_001, "101%"],
])(
  "shows more than 100%% only above the plan: %i products, %i searches",
  (products, searches, percent) => {
    const plan = { name: "Small", maxProducts: 2000, maxSearches: 10_000, products, searches };
    expect(formatStores([store], new Map([[id, plan]]))).toMatch(new RegExp(`Small ${percent}$`));
  },
);
