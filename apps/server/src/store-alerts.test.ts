import type { StoreId, StoreProblem } from "@primrow/core";
import { expect, it } from "vitest";
import { findNews, type Memory, parseMemory } from "./store-alerts.ts";
import type { StoreState } from "./store-states.ts";

const problem = (code: string, changes: Partial<StoreProblem> = {}): StoreProblem => ({
  ...{ code, text: `${code}.`, firstStep: "Look." },
  ...changes,
});
const FAILED = problem("import_failed");
const LATE = problem("changes_late", { isDelay: true });

const store = (id: string, problems: StoreProblem[] = [], step?: "running"): StoreState => ({
  ...{ id: id as StoreId, oldestChange: null, index: "ready", problems },
  ...(step && {
    shop: { domain: "private", import: step, oldestChange: null, lastComparison: null },
  }),
});

/** Does one check at each of these minutes, and gives the lines with their minute. */
function run(checks: [minute: number, stores: StoreState[]][], start?: Memory) {
  let memory = start;
  const news: string[] = [];
  for (const [minute, stores] of checks) {
    const result = findNews(stores, memory, minute * 60_000);
    // As the command does it.
    memory = parseMemory(`${JSON.stringify(result.memory)}\nother text`);
    news.push(...result.lines.map((line) => `${minute}: ${line.split(" First")[0]}`));
  }
  return { news, memory };
}
/** The checks run for a long time, so a start of the server is no cause of a delay. */
const running: Memory = { startedAt: -1e9, checkedAt: 0, stores: {} };
const every5 = (count: number, stores: StoreState[], from = 5): [number, StoreState[]][] =>
  Array.from({ length: count }, (_, index) => [from + index * 5, stores]);

it("tells a problem at the second check, and only one time", () => {
  const stores = [store("a", [FAILED]), store("b", [LATE]), store("c")];
  expect(run(every5(50, stores), running).news).toEqual([
    "10: Store a has a problem. import_failed.",
    "10: Store b has a problem. changes_late.",
  ]);
});

it("accepts a check that is some seconds early", () => {
  const checks: [number, StoreState[]][] = [
    [5, [store("a", [FAILED])]],
    [9.7, [store("a", [FAILED])]],
  ];
  expect(run(checks, running).news).toHaveLength(1);
});

it("tells the end after 10 good minutes", () => {
  const checks = [
    ...every5(3, [store("a", [FAILED])]),
    ...every5(1, [store("a")], 20),
    ...every5(1, [store("a", [FAILED])], 25),
    ...every5(5, [store("a")], 30),
  ];
  expect(run(checks, running).news).toEqual([
    "10: Store a has a problem. import_failed.",
    "40: Store a is good again.",
  ]);
  expect(run(checks, running).memory?.stores, "no old data stays").toEqual({});
});

it("tells the end when the store does not exist now", () => {
  const checks = [...every5(3, [store("a", [FAILED])]), ...every5(5, [], 20)];
  expect(run(checks, running).news.at(-1)).toBe("30: Store a is good again.");
});

it("ignores a problem that ends before the next check", () => {
  const checks = [0, 1, 2, 3, 4].flatMap((n) => [
    ...every5(1, [store("a", [LATE])], 5 + n * 10),
    ...every5(1, [store("a")], 10 + n * 10),
  ]);
  expect(run(checks, running).news).toEqual([]);
});

it("does not take the next try of a failed import for its end", () => {
  const hour = (from: number) => [
    ...every5(9, [store("a", [FAILED])], from),
    ...every5(3, [store("a", [], "running")], from + 45),
  ];
  expect(run([...hour(5), ...hour(65), ...hour(125)], running).news).toHaveLength(1);
});

it("tells a second problem of the same store, but not each change between the two", () => {
  const checks = [0, 1, 2].flatMap((n) => [
    ...every5(3, [store("a", [FAILED])], 5 + n * 30),
    ...every5(3, [store("a", [LATE])], 20 + n * 30),
  ]);
  expect(run(checks, running).news).toEqual([
    "10: Store a has a problem. import_failed.",
    "25: Store a has a problem. changes_late.",
  ]);
});

it("gives late work 15 minutes after a stop of the server, but not a failed import", () => {
  const stores = [store("a", [FAILED]), store("b", [LATE])];
  const news = ["65: Store a has a problem. import_failed."];
  expect(run(every5(3, stores, 60), running).news, "no check for one hour").toEqual(news);
  expect(run(every5(3, stores, 60)).news, "the first checks").toEqual(news);
  expect(run(every5(5, stores, 60)).news).toEqual([
    ...news,
    "75: Store b has a problem. changes_late.",
  ]);
});

it("waits longer for the new indexes of a new version", () => {
  const index = problem("index_old", { isDelay: true, patienceMinutes: 60 });
  expect(run(every5(12, [store("a", [index])]), running).news).toEqual([]);
  expect(run(every5(20, [store("a", [index])]), running).news).toEqual([
    "65: Store a has a problem. index_old.",
  ]);
});

it("starts again with a memory that nobody can read", () => {
  for (const text of ["", "{", "null", "[]", '{"checkedAt": 1}', "news\n{}"]) {
    expect(parseMemory(text), text).toBeUndefined();
  }
});
