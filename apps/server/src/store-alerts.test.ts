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

const DELETION = new Date("2027-01-31T03:00:00Z");
/** The merchant removed the last app. */
const removed = (id: string, problems: StoreProblem[] = [], deletionAt = DELETION): StoreState => ({
  ...store(id, problems),
  shop: {
    ...{ domain: "private", import: "app removed", oldestChange: null, lastComparison: null },
    deletionAt,
  },
});
const removedLine = (id: string, time = "2027-01-31T03:00:00.000Z") =>
  `Store ${id} has no app now (app removed). If no merchant opens one, its data goes after ${time}.`;
const NO_ACCESS = problem("no_access");
const NOT_DELETED = problem("deletion_late", { isDelay: true });

/** Does one check at each of these minutes, and gives the lines with their minute. */
function run(checks: [minute: number, stores: StoreState[]][], start?: Memory) {
  let memory = start;
  const news: string[] = [];
  for (const [minute, stores] of checks) {
    const result = findNews(stores, memory, minute * 60_000);
    // As the command does it.
    memory = parseMemory(`${JSON.stringify(result.memory)}\nother text`);
    news.push(
      ...result.lines.map((line) => `${minute}: ${line.split(/ First| After a restore/)[0]}`),
    );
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

it("tells a problem that comes back while a different one stays", () => {
  const FULL = problem("events_full");
  const INDEX = problem("index_absent");
  const always = (from: number, count: number, ...others: StoreProblem[]) =>
    every5(count, [store("a", [FULL, ...others])], from);
  const hour = 12;
  const checks = [
    ...always(5, 3, INDEX),
    ...always(20, 100 * hour),
    ...always(20 + 6000, 3, INDEX),
    ...always(35 + 6000, 2),
    // A problem that comes and goes gives no alert each time.
    ...always(45 + 6000, 3, INDEX),
  ];
  expect(run(checks, running).news).toEqual([
    "10: Store a has a problem. events_full.",
    "10: Store a has a problem. index_absent.",
    "6025: Store a has a problem. index_absent.",
  ]);

  // The full store has a short good time between the two problems.
  const between = [
    ...every5(3, [store("a", [INDEX])]),
    ...every5(1, [store("a")], 20),
    ...always(25, 2 * hour),
    ...always(145, 3, INDEX),
  ];
  expect(run(between, running).news).toEqual([
    "10: Store a has a problem. index_absent.",
    "30: Store a has a problem. events_full.",
    "150: Store a has a problem. index_absent.",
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

it("does not take one missing check for a stop of the server", () => {
  const checks: [number, StoreState[]][] = [5, 15, 25].map((at) => [at, [store("a", [LATE])]]);
  expect(run(checks, running).news).toEqual(["15: Store a has a problem. changes_late."]);
});

it("remembers a problem while an import runs, so it does not start again after it", () => {
  for (const hidden of [LATE, FAILED, problem("comparison_late", { isDelay: true })]) {
    const checks = [
      ...every5(1, [store("a", [hidden])], 5),
      ...every5(3, [store("a", [], "running")], 10),
      ...every5(1, [store("a", [hidden])], 25),
    ];
    expect(run(checks, running).news).toEqual([`25: Store a has a problem. ${hidden.code}.`]);
  }
});

it("does not add two short problems during an import, which hides neither of them", () => {
  const INDEX = problem("index_late", { isDelay: true });
  const between = (first: StoreProblem, second: StoreProblem) => [
    ...every5(1, [store("a", [first], "running")], 5),
    ...every5(22, [store("a", [], "running")], 10),
    ...every5(1, [store("a", [second], "running")], 120),
  ];
  const damaged = problem("index_damaged", { isDelay: true });
  const late = problem("import_late", { isDelay: true });
  const stopped = problem("import_stopped");
  for (const [first, second] of [
    [INDEX, INDEX],
    [INDEX, damaged],
    [late, late],
    [stopped, stopped],
    [late, stopped],
  ] as const) {
    const { news } = run(between(first, second), running);
    expect(news, `${first.code}, and then ${second.code}`).toEqual([]);
  }

  const long = every5(2, [store("a", [INDEX], "running")], 125);
  expect(run([...between(INDEX, INDEX), ...long], running).news, "a long one").toEqual([
    "125: Store a has a problem. index_late.",
  ]);
  // The import can hide the first problem, so the store can have one for all this time.
  const hidden = [
    ...every5(1, [store("a", [FAILED])], 5),
    ...every5(2, [store("a", [], "running")], 10),
    ...every5(1, [store("a", [INDEX], "running")], 20),
  ];
  expect(run(hidden, running).news).toEqual(["20: Store a has a problem. index_late."]);
});

it("tells a store that always has a problem, also when each check finds a different one", () => {
  const OTHER = problem("comparison_late", { isDelay: true });
  const inTurn = (count: number, from = 5) =>
    Array.from({ length: count }, (_, n) =>
      every5(1, [store("a", [n % 2 ? OTHER : LATE])], from + n * 5),
    ).flat();
  expect(run(inTurn(50), running).news).toEqual(["20: Store a has a problem. comparison_late."]);

  const withPause = [0, 1, 2].flatMap((n) => [
    ...inTurn(3, 5 + n * 20),
    ...every5(1, [store("a")], 20 + n * 20),
  ]);
  expect(run(withPause, running).news, "it ends each time").toEqual([]);

  const index = problem("index_old", { isDelay: true, patienceMinutes: 60 });
  expect(run(every5(12, [store("a", [index])]), running).news, "normal work").toEqual([]);
  expect(run(inTurn(3, 60), running).news, "a stop of the server").toEqual([]);
});

it("starts again when the clock goes back", () => {
  const day = 24 * 60;
  const ahead = run(every5(5, [store("a", [LATE]), store("b", [FAILED])], day), running).memory;
  const { news, memory } = run(every5(5, [store("a", [LATE]), store("b", [FAILED])]), ahead);
  expect(news, "the operator got both one day ahead").toEqual([]);
  expect(memory?.startedAt).toBe(5 * 60_000);

  const first = run(every5(1, [store("a", [LATE]), store("b", [FAILED])], day)).memory;
  expect(run(every5(5, [store("a", [LATE]), store("b", [FAILED])]), first).news).toEqual([
    "10: Store b has a problem. import_failed.",
    "20: Store a has a problem. changes_late.",
  ]);

  const good = run(
    [...every5(3, [store("a", [FAILED])], day), ...every5(1, [store("a")], day + 15)],
    running,
  ).memory;
  expect(run(every5(4, [store("a")]), good).news).toEqual(["15: Store a is good again."]);
});

it("starts again with a memory that nobody can read", () => {
  for (const text of ["", "{", "null", "[]", '{"checkedAt": 1}', "news\n{}"]) {
    expect(parseMemory(text), text).toBeUndefined();
  }
});

it("tells one time that a good store lost its app, at the first check", () => {
  const checks = [...every5(2, [store("a")]), ...every5(300, [removed("a")], 15)];
  expect(run(checks, running).news).toEqual([`15: ${removedLine("a")}`]);
});

it("does not take a store that lost its app for a good one", () => {
  const checks = [...every5(3, [store("a", [NO_ACCESS])]), ...every5(300, [removed("a")], 20)];
  expect(run(checks, running).news).toEqual([
    "10: Store a has a problem. no_access.",
    `20: ${removedLine("a")}`,
  ]);
});

it("tells it also at the first check, and with the memory of an older version", () => {
  const older = { ...running, stores: { a: { since: { no_access: 0 }, told: ["no_access"] } } };
  for (const start of [undefined, older]) {
    expect(run(every5(20, [removed("a")]), start).news).toEqual([`5: ${removedLine("a")}`]);
  }
});

it("tells it again when the merchant came back and left again", () => {
  const back = [
    ...every5(1, [removed("a")]),
    // Shopify refuses the connection, and then a late message comes.
    ...every5(1, [store("a", [NO_ACCESS])], 10),
    ...every5(3, [removed("a")], 15),
  ];
  expect(run(back, running).news).toEqual([`5: ${removedLine("a")}`, `15: ${removedLine("a")}`]);
});

it("tells that a merchant who opened the app stopped the deletion", () => {
  const checks = [...every5(3, [removed("a")]), ...every5(5, [store("a")], 20)];
  expect(run(checks, running).news).toEqual([
    `5: ${removedLine("a")}`,
    "30: Store a is good again.",
  ]);
});

it("is silent when the server deletes the store in time, and tells a late deletion and its end", () => {
  const inTime = [...every5(3, [removed("a")]), ...every5(5, [], 20)];
  expect(run(inTime, running).news).toEqual([`5: ${removedLine("a")}`]);
  const late = [
    ...every5(3, [removed("a")]),
    ...every5(5, [removed("a", [NOT_DELETED])], 20),
    ...every5(5, [], 45),
  ];
  expect(run(late, running).news).toEqual([
    `5: ${removedLine("a")}`,
    "25: Store a has a problem. deletion_late.",
    "45: Store a is deleted.",
  ]);
});

it("does not take a deleted store for a good one with the memory of an older version", () => {
  const known = { since: {}, told: ["app_removed"], isRemoved: true };
  const older = { ...running, stores: { a: known } };
  expect(run(every5(5, []), older).news).toEqual([]);
  const late = { ...running, stores: { a: { ...known, told: [...known.told, "deletion_late"] } } };
  expect(run(every5(5, []), late).news).toEqual(["5: Store a is deleted."]);
});

it("forgets the earlier problems of a store that lost its app", () => {
  const before = [...every5(3, [store("a", [NO_ACCESS])]), ...every5(3, [removed("a")], 20)];
  const start = run(before, running).memory;
  expect(run(every5(5, [], 35), start).news, "its deletion in time is no news").toEqual([]);
  expect(run(every5(5, [store("a", [NO_ACCESS])], 35), start).news).toEqual([
    "40: Store a has a problem. no_access.",
  ]);
});

it.each(["2027-01-31T03:04:00.000Z", "2027-01-29T03:00:00.000Z"])(
  "tells the new time %s when the merchant came back and left again between two checks",
  (time) => {
    const again = removed("a", [], new Date(time));
    const checks = [...every5(3, [removed("a")]), ...every5(20, [again], 20)];
    expect(run(checks, running).news).toEqual([
      `5: ${removedLine("a")}`,
      `20: ${removedLine("a", time)}`,
    ]);
  },
);

it("tells an earlier time only when it is one day or more before the time that it told", () => {
  const at = (time: string) => [removed("a", [], new Date(time))];
  const checks: [number, StoreState[]][] = [
    ...every5(3, at("2027-01-31T03:00:00Z")),
    ...every5(3, at("2027-01-30T04:00:00Z"), 20),
    ...every5(3, at("2027-01-30T03:00:00Z"), 35),
    // Two steps of 15 hours.
    ...every5(3, at("2027-01-29T12:00:00Z"), 50),
    ...every5(3, at("2027-01-28T21:00:00Z"), 65),
  ];
  expect(run(checks, running).news).toEqual([
    `5: ${removedLine("a")}`,
    `35: ${removedLine("a", "2027-01-30T03:00:00.000Z")}`,
    `65: ${removedLine("a", "2027-01-28T21:00:00.000Z")}`,
  ]);
});
