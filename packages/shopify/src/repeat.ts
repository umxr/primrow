import { setTimeout as sleep } from "node:timers/promises";
import { describeError } from "./errors.ts";

export interface RunOptions {
  signal: AbortSignal;
  /** Gets only IDs, counts and error codes. */
  log: (message: string) => void;
}

const LOOK_FOR_WORK_MS = 500;
const PAUSE_AFTER_ERROR_MS = 5000;

/**
 * Looks for work until the signal stops it, and also each time that work ends, because its place is
 * free then. `startWork` gives each promise to `track`. At the end, this waits for all of them.
 */
export async function repeat(
  { signal, log }: RunOptions,
  name: string,
  startWork: (track: (work: Promise<void>) => void) => Promise<void>,
): Promise<void> {
  const active = new Set<Promise<void>>();
  let wake = () => {};
  const track = (work: Promise<void>) => {
    const done = work
      .catch((error) => log(`The work on ${name} stopped: ${describeError(error)}`))
      .then(() => {
        active.delete(done);
        wake();
      });
    active.add(done);
  };

  while (!signal.aborted) {
    const workEnds = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const pause = await startWork(track).then(
      () => LOOK_FOR_WORK_MS,
      (error) => {
        log(`The server cannot look for ${name}: ${describeError(error)}`);
        return PAUSE_AFTER_ERROR_MS;
      },
    );
    await Promise.race([workEnds, sleep(pause, undefined, { signal }).catch(() => {})]);
  }
  await Promise.all(active);
}
