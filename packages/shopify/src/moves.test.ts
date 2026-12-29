import { expect, it } from "vitest";
import { applyMoves, toMoves } from "./moves.ts";

/** Gives the same numbers in each run. */
function createRandom(seed: number) {
  let state = seed;
  return (end: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * end);
  };
}

/** The simple and slow way to find how many items can stay. */
function countInOrder(present: string[], wanted: string[]) {
  const lengths: number[] = [];
  const places = wanted.map((id) => present.indexOf(id));
  for (const place of places) {
    const shorter = lengths.filter((_, index) => (places[index] as number) < place);
    lengths.push(Math.max(0, ...shorter) + 1);
  }
  return Math.max(0, ...lengths);
}

it("puts each list in the new order with the fewest moves", () => {
  const random = createRandom(311);
  for (let round = 0; round < 2000; round++) {
    const present = Array.from({ length: random(12) }, (_, index) => `p${index}`);
    const wanted = [...present];
    for (let change = random(8); change > 0 && wanted.length > 0; change--) {
      const [item = ""] = wanted.splice(random(wanted.length), 1);
      wanted.splice(random(wanted.length + 1), 0, item);
    }
    const moves = toMoves(present, wanted);
    expect(applyMoves(present, moves), `${present} to ${wanted}`).toEqual(wanted);
    expect(moves).toHaveLength(present.length - countInOrder(present, wanted));
  }
});

it("puts the items that the new order does not have at the end, and ignores unknown ones", () => {
  const present = ["a", "b", "c", "d", "e"];
  const wanted = ["x", "e", "c", "y", "e"];
  expect(applyMoves(present, toMoves(present, wanted))).toEqual(["e", "c", "a", "b", "d"]);
  expect(toMoves(present, [])).toEqual([]);
  expect(toMoves([], wanted)).toEqual([]);
});

it("is fast for the largest collection", { timeout: 30_000 }, () => {
  const present = Array.from({ length: 250_000 }, (_, index) => `gid://shopify/Product/${index}`);
  const start = performance.now();
  expect(toMoves(present, present.toReversed())).toHaveLength(249_999);
  // This needs 0.1 seconds, and 2.2 on a busy computer of CI. One search in the list for each item
  // needs more than one minute.
  expect(performance.now() - start).toBeLessThan(10_000);
});
