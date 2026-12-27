import { expect, it } from "vitest";
import { toMoves } from "./moves.ts";

/** Does the moves one after the other, as Shopify does. */
function apply(present: string[], moves: ReturnType<typeof toMoves>) {
  const list = [...present];
  for (const { id, newPosition } of moves) {
    const [item = ""] = list.splice(list.indexOf(id), 1);
    list.splice(Number(newPosition), 0, item);
  }
  return list;
}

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
    expect(apply(present, moves), `${present} to ${wanted}`).toEqual(wanted);
    expect(moves).toHaveLength(present.length - countInOrder(present, wanted));
  }
});

it("puts the items that the new order does not have at the end, and ignores unknown ones", () => {
  const present = ["a", "b", "c", "d", "e"];
  const wanted = ["x", "e", "c", "y", "e"];
  expect(apply(present, toMoves(present, wanted))).toEqual(["e", "c", "a", "b", "d"]);
  expect(toMoves(present, [])).toEqual([]);
  expect(toMoves([], wanted)).toEqual([]);
});

it("is fast for the largest collection", () => {
  const present = Array.from({ length: 250_000 }, (_, index) => `gid://shopify/Product/${index}`);
  const start = performance.now();
  expect(toMoves(present, present.toReversed())).toHaveLength(249_999);
  expect(performance.now() - start).toBeLessThan(2000);
});
