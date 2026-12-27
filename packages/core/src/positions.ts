/**
 * The place of an item in a list is a number with a large gap to the next one. A move thus changes
 * the number of one item, and the search index must write only that product again.
 */
export type Positions = ReadonlyMap<string, number>;

/** The gap can take 20 items, one after the other at the same place, before it is full. */
const GAP = 2 ** 30;
const MIN_GAP = 2 ** 10;
/** The distance between two positions is at most two times this number, and thus always exact. */
const LIMIT = 2 ** 52;

/** Items that are together in the list and need a new position. The end is not part of it. */
interface Run {
  start: number;
  end: number;
}

/**
 * Marks the longest list of positions that is already in order. An item without a position is not in
 * it. Each entry of `ends` is the smallest last position of a list with that length.
 */
export function findOrdered(positions: Float64Array): Uint8Array {
  const ends: number[] = [];
  const previous = new Int32Array(positions.length);
  const at = (length: number) => positions[ends[length] as number] as number;
  positions.forEach((position, index) => {
    if (Number.isNaN(position)) return;
    let low = 0;
    let high = ends.length;
    // Most items did not move, and then the list only becomes longer.
    if (high > 0 && at(high - 1) < position) low = high;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (at(middle) < position) low = middle + 1;
      else high = middle;
    }
    previous[index] = ends[low - 1] ?? -1;
    ends[low] = index;
  });
  const isOrdered = new Uint8Array(positions.length);
  for (let index = ends.at(-1) ?? -1; index >= 0; index = previous[index] as number) {
    isOrdered[index] = 1;
  }
  return isOrdered;
}

function findRuns(isKept: Uint8Array): Run[] {
  const runs: Run[] = [];
  let start = isKept.indexOf(0);
  while (start >= 0) {
    const next = isKept.indexOf(1, start);
    const end = next < 0 ? isKept.length : next;
    runs.push({ start, end });
    start = isKept.indexOf(0, end);
  }
  return runs;
}

/**
 * Compares a list with the positions that its items have now. Gives only the new positions, for the
 * fewest items that put the list in order. When a gap is full, some items near it also move.
 */
export function placeItems(ids: readonly string[], current: Positions): Positions {
  const positions = Float64Array.from(ids, (id) => current.get(id) ?? Number.NaN);
  const isKept = findOrdered(positions);

  /** The item before the run and the item after it keep their positions, if there are such items. */
  function spaceOf({ start, end }: Run) {
    const [isFirst, isLast] = [start === 0, end === ids.length];
    const before = isFirst ? (isLast ? 0 : -LIMIT) : (positions[start - 1] as number);
    const after = isLast ? LIMIT : (positions[end] as number);
    const gap = Math.floor((after - before) / (end - start + 1));
    // The space at the two ends is very large, and later items also need a part of it.
    const step = isFirst || isLast ? Math.min(gap, GAP) : gap;
    return { step, from: isFirst && !isLast ? after - step * (end - start + 1) : before };
  }

  let runs = findRuns(isKept);
  for (let reach = 4; ; reach *= 2) {
    const full = runs.filter((run) => spaceOf(run).step < MIN_GAP);
    if (full.length === 0) break;
    for (const { start, end } of full) isKept.fill(0, Math.max(0, start - reach), end + reach);
    runs = findRuns(isKept);
  }

  const placed = new Map<string, number>();
  for (const run of runs) {
    const { step, from } = spaceOf(run);
    ids.slice(run.start, run.end).forEach((id, index) => {
      placed.set(id, from + step * (index + 1));
    });
  }
  return placed;
}
