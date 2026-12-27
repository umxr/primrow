import { findOrdered } from "@primrow/core";

/** Shopify wants the position as a text. */
export interface Move {
  id: string;
  newPosition: string;
}

/** Does the moves one after the other, as Shopify does. */
export function applyMoves(present: readonly string[], moves: readonly Move[]): string[] {
  const ids = [...present];
  for (const { id, newPosition } of moves) {
    ids.splice(ids.indexOf(id), 1);
    ids.splice(Number(newPosition), 0, id);
  }
  return ids;
}

/**
 * Gives the fewest moves that change the list `present` to the order `wanted`. Shopify does them one
 * after the other, and each position is the place in the list at that time. The items that are not in
 * `wanted` go to the end, in their present order.
 */
export function toMoves(present: readonly string[], wanted: readonly string[]): Move[] {
  const indexOf = new Map(present.map((id, index) => [id, index]));
  const ids = [...new Set([...wanted, ...present])].filter((id) => indexOf.has(id));
  const indexes = Float64Array.from(ids, (id) => indexOf.get(id) as number);
  const isKept = findOrdered(indexes);

  const moves: Move[] = [];
  const hasMoved = new Uint8Array(present.length);
  /** The place is after the items of `present` before this index. Some of them move later. */
  let passed = 0;
  let waiting = 0;
  ids.forEach((id, place) => {
    const index = indexes[place] as number;
    if (isKept[place]) {
      for (; passed < index; passed++) if (!hasMoved[passed]) waiting++;
      passed++;
      return;
    }
    if (index < passed) waiting--;
    hasMoved[index] = 1;
    moves.push({ id, newPosition: String(place + waiting) });
  });
  return moves;
}
