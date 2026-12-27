import { setImmediate } from "node:timers/promises";

/** A search of a shopper needs some of these parts of time until its answer. */
const MAX_PART_MS = 2;

let started = 0;
let last: Promise<unknown> = Promise.resolve();

/**
 * Call it often in work that needs a long time. It lets the server do its other work after each part.
 * All callers together get one part at a time, so that many of them are not slower for the others
 * than one.
 */
export async function pause(): Promise<void> {
  if (performance.now() - started < MAX_PART_MS) return;
  const turn = last.then(() => setImmediate());
  last = turn;
  await turn;
  started = performance.now();
}
