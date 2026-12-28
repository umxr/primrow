import type { StoreProblem } from "@primrow/core";
import { isImporting, type StoreState } from "./store-states.ts";

/**
 * What the regular check knows from the last time. All its numbers are times in milliseconds, but not
 * the ones in the codes.
 */
export interface Memory {
  /** The first check after the server did not answer for some time. */
  startedAt: number;
  checkedAt: number;
  stores: Record<string, KnownStore>;
}

interface KnownStore {
  /** When a check found each problem that the store has now. */
  since: Record<string, number>;
  /** The codes that the operator got. They stay until all problems of the store end. */
  told: string[];
  /** The first check without a problem, after the operator got one. */
  goodSince?: number;
}

const MINUTE = 60_000;
/** The regular check runs every 5 minutes. A check can be some seconds early. */
const SOME_SECONDS = 30_000;
/** So the second check with the same problem tells it. A fault that ends itself gives no alert. */
const PATIENCE = 5 * MINUTE - SOME_SECONDS;
/** Longer than the patience, so that a problem that comes and goes does not give an alert each time. */
const PATIENCE_FOR_END = 10 * MINUTE - SOME_SECONDS;
/** After more than one missing check, the server was stopped, and all its work is late. */
const GAP = 12 * MINUTE;
const PATIENCE_AFTER_START = 15 * MINUTE - SOME_SECONDS;

/** Reads only the first line. Nobody can repair the memory, so a damaged one is the same as none. */
export function parseMemory(text: string): Memory | undefined {
  try {
    const memory = JSON.parse(text.split("\n", 1)[0] ?? "");
    return typeof memory?.checkedAt === "number" && memory.stores ? memory : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Compares the stores with the last check. Gives the next memory, and one line for each problem that is
 * new and for each store that is good again. The lines can go to other companies.
 */
export function findNews(
  states: readonly StoreState[],
  last: Memory | undefined,
  now: number,
): { memory: Memory; lines: string[] } {
  const hasGap = !last || now - last.checkedAt > GAP;
  const startedAt = hasGap ? now : last.startedAt;
  const memory: Memory = { startedAt, checkedAt: now, stores: {} };
  const problemLines: string[] = [];
  const goodLines: string[] = [];

  const isLongEnough = ({ isDelay, patienceMinutes }: StoreProblem, since: number) => {
    const patience = patienceMinutes === undefined ? PATIENCE : patienceMinutes * MINUTE;
    if (isDelay && now - startedAt < PATIENCE_AFTER_START) return false;
    return now - since >= patience;
  };

  const byId = new Map<string, StoreState>(states.map((state) => [state.id, state]));
  for (const id of new Set([...byId.keys(), ...Object.keys(last?.stores ?? {})])) {
    // The merchant can remove the app and the store, and then the problem is gone too.
    const state = byId.get(id);
    const known = last?.stores[id] ?? { since: {}, told: [] };
    const problems = state?.problems ?? [];
    // A failed import tries again. While it runs, nobody knows if the problem is gone.
    const isOpen = state !== undefined && isImporting(state);

    const since: KnownStore["since"] = isOpen ? { ...known.since } : {};
    const told = [...known.told];
    for (const problem of problems) {
      const { code, text, firstStep } = problem;
      since[code] = known.since[code] ?? now;
      if (told.includes(code) || !isLongEnough(problem, since[code])) continue;
      told.push(code);
      problemLines.push(`Store ${id} has a problem. ${text} First step: ${firstStep}`);
    }

    if (problems.length > 0 || isOpen) {
      if (Object.keys(since).length > 0 || told.length > 0) memory.stores[id] = { since, told };
      continue;
    }
    if (told.length === 0) continue;
    const goodSince = known.goodSince ?? now;
    if (now - goodSince < PATIENCE_FOR_END) memory.stores[id] = { since, told, goodSince };
    else goodLines.push(`Store ${id} is good again.`);
  }
  return { memory, lines: [...problemLines, ...goodLines] };
}
