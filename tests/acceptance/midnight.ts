import { setTimeout as sleep } from "node:timers/promises";

const DAY_MS = 86_400_000;

/** For a test that uses the number of one day in UTC. Waits when the day ends in less than this time. */
export async function avoidMidnight(ms: number) {
  const left = DAY_MS - (Date.now() % DAY_MS);
  // The clock of the database can be some milliseconds behind.
  if (left < ms) await sleep(left + 1000);
}
