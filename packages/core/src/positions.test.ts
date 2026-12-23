import { expect, it } from "vitest";
import { type Positions, placeItems } from "./positions.ts";

/** A list that keeps its positions, as the catalog does. Each save gives the number of changes. */
function createList(positions: Positions = new Map()) {
  let current = positions;
  return {
    save(ids: string[]) {
      const placed = placeItems(ids, current);
      current = new Map(ids.map((id) => [id, placed.get(id) ?? current.get(id) ?? Number.NaN]));
      const sorted = [...current].toSorted(([, a], [, b]) => a - b);
      if (sorted.some(([id], index) => id !== ids[index])) throw new Error("The order is wrong");
      const values = new Set(current.values());
      if (values.size !== ids.length) throw new Error("Two items have the same position");
      if (![...values].every(Number.isSafeInteger)) throw new Error("A position is not exact");
      return placed.size;
    },
  };
}
const names = (count: number, name = "i") => Array.from({ length: count }, (_, i) => name + i);

/** Gives the same numbers in each run, so that a failure is not only an accident. */
function createRandom(seed: number) {
  let state = seed;
  return (end: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * end);
  };
}

/** The simple and slow way to find how many items can stay. */
function countInOrder(ids: string[], before: string[]) {
  const places = ids.map((id) => before.indexOf(id));
  const lengths: number[] = [];
  for (const place of places) {
    const shorter = lengths.filter((_, j) => (places[j] as number) < place);
    lengths.push(place < 0 ? 0 : Math.max(0, ...shorter) + 1);
  }
  return Math.max(0, ...lengths);
}

it("changes the fewest items after random moves, additions and removals", () => {
  const random = createRandom(334);
  for (let round = 0; round < 300; round++) {
    const list = createList();
    let ids = names(random(30));
    expect(list.save(ids)).toBe(ids.length);
    for (let step = 0; step < 10; step++) {
      const next = [...ids];
      for (let action = random(6); action >= 0; action--) {
        const from = random(next.length);
        const taken = random(3) > 0 ? next.splice(from, 1 + random(3)) : [];
        const added = random(2) > 0 ? [`new ${round} ${step} ${action}`] : taken;
        next.splice(random(next.length + 1), 0, ...added);
      }
      expect(list.save(next)).toBe(next.length - countInOrder(next, ids));
      ids = next;
    }
  }
});

it.each([
  ["at the start", 0],
  ["after the first item", 1],
  ["in the middle", 100],
  ["before the last item", 199],
])("changes only some items when 1,000 new ones come %s, one by one", (_, place) => {
  const list = createList();
  let ids = names(200);
  list.save(ids);
  let total = 0;
  for (const id of names(1000, "new")) {
    ids = ids.toSpliced(place, 0, id);
    const count = list.save(ids);
    expect(count).toBeLessThan(100);
    total += count;
  }
  expect(total).toBeLessThan(5 * 1000);
});

it("makes space when the positions have no gaps or are at the limit", () => {
  const ids = names(1000);
  // The previous version of the server saves such positions.
  const dense = createList(new Map(ids.map((id, index) => [id, index + 1])));
  expect(dense.save(ids)).toBe(0);
  const next = ids.toSpliced(500, 0, "new");
  dense.save(next);
  expect(dense.save(next.toSpliced(500, 0, "newer"))).toBe(1);

  for (const limit of [2 ** 52, -(2 ** 52)]) {
    const list = createList(new Map([["last", limit]]));
    list.save(["a", "last", "b"]);
    expect(list.save(["a", "new", "last", "b"])).toBe(1);
  }
});

it("orders a very large list again in a short time", () => {
  const list = createList();
  const ids = names(250_000);
  list.save(ids);
  const start = performance.now();
  expect(list.save(ids.toReversed())).toBe(249_999);
  const random = createRandom(1);
  const mixed = Map.groupBy(ids, () => random(50_000));
  list.save([...mixed.values()].flat());
  // An algorithm that compares all pairs needs minutes.
  expect(performance.now() - start).toBeLessThan(10_000);
});
