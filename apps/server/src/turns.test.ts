import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTurns, limitsFor, NoTurnError } from "./turns.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function start(limits = { total: 4, perStore: 3, perClient: 2 }) {
  const turns = createTurns(limits, 1000);
  /** The names of the tasks that run now, in the order of their start. */
  const running: string[] = [];
  const ends = new Map<string, () => void>();
  /** The name of a task is its store, its client and a number: "a.x.1". */
  function add(name: string) {
    const [storeId = "", client] = name.split(".");
    const result = turns.take({ storeId, client: client || undefined }, () => {
      running.push(name);
      return new Promise<string>((resolve) => ends.set(name, () => resolve(name)));
    });
    return result.catch((error) => error);
  }
  async function end(name: string) {
    running.splice(running.indexOf(name), 1);
    ends.get(name)?.();
    await vi.advanceTimersByTimeAsync(0);
  }
  return { turns, running, add, end };
}
const names = (owner: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${owner}.${i + 1}`);

it("limits the tasks of a client, of a store and of all stores", () => {
  const { running, add } = start();
  for (const name of [...names("a.x", 3), ...names("a.y", 3), ...names("b.x", 3)]) add(name);
  expect(running).toEqual(["a.x.1", "a.x.2", "a.y.1", "b.x.1"]);
});

it("uses the limit of the store for many shoppers together", () => {
  const { running, add } = start();
  for (const name of names("a.", 5)) add(name);
  expect(running).toEqual(["a..1", "a..2", "a..3"]);
});

it("does not mix a client without a name with many shoppers together", () => {
  const { turns } = start({ total: 9, perStore: 9, perClient: 1 });
  const task = vi.fn(() => new Promise(() => {}));
  for (const client of ["", "", undefined, undefined])
    void turns.take({ storeId: "a", client }, task);
  expect(task).toHaveBeenCalledTimes(3);
});

it("gives a free place to the store, and then to the client, with the fewest tasks", async () => {
  const { running, add, end } = start({ total: 3, perStore: 3, perClient: 3 });
  for (const name of [...names("a.x", 9), ...names("a.y", 1), ...names("b.x", 9)]) add(name);
  expect(running).toEqual(["a.x.1", "a.x.2", "a.x.3"]);
  await end("a.x.1");
  expect(running.at(-1)).toBe("b.x.1");
  await end("a.x.2");
  expect(running.at(-1), "both stores have one task, and the last turn was for b").toBe("a.y.1");
  await end("a.y.1");
  expect(running.at(-1), "both stores have one task, and the last turn was for a").toBe("b.x.2");
});

it("refuses a task that waits too long, and tells whose fault it is", async () => {
  const { running, add, end } = start({ total: 2, perStore: 2, perClient: 1 });
  add("a.x.1");
  const own = add("a.x.2");
  add("b.x.1");
  const other = add("c.x.1");
  await vi.advanceTimersByTimeAsync(1000);
  for (const [task, isOwnFault] of [
    [own, true],
    [other, false],
  ] as const) {
    const error = await task;
    expect(error).toBeInstanceOf(NoTurnError);
    expect(error.isOwnFault).toBe(isOwnFault);
  }
  await end("a.x.1");
  await end("b.x.1");
  add("c.x.2");
  expect(running, "the refused tasks never start").toEqual(["c.x.2"]);
});

it("frees the place of a task that fails", async () => {
  const { turns } = start({ total: 1, perStore: 1, perClient: 1 });
  const owner = { storeId: "a", client: "x" };
  await expect(turns.take(owner, () => Promise.reject(new Error("broken")))).rejects.toThrow(
    "broken",
  );
  await expect(turns.take(owner, async () => "next")).resolves.toBe("next");
});

it("starts more tasks when the engine gets more processors", async () => {
  const { turns, running, add } = start({ total: 1, perStore: 1, perClient: 1 });
  for (const name of names("a.", 20)) add(name);
  expect(running).toHaveLength(1);
  turns.changeLimits(limitsFor(12));
  await vi.advanceTimersByTimeAsync(0);
  expect(running).toHaveLength(12);
});

it.each([
  [1, { total: 8, perStore: 6, perClient: 2 }],
  [4, { total: 8, perStore: 6, perClient: 2 }],
  [12, { total: 16, perStore: 12, perClient: 4 }],
  [32, { total: 43, perStore: 32, perClient: 4 }],
  [96, { total: 59, perStore: 44, perClient: 4 }],
])("knows the limits for %i processors", (processors, limits) => {
  expect(limitsFor(processors)).toEqual(limits);
});
