import type { StoreProblem } from "@primrow/core";
import { isImporting, isPresent, type StoreState } from "./store-states.ts";

/**
 * What the regular check knows from the last time. All its numbers are times in milliseconds, but not
 * the ones in the codes and in the ISO times.
 */
export interface Memory {
  /** The first check after the server did not answer for some time. */
  startedAt: number;
  checkedAt: number;
  stores: Record<string, KnownStore>;
}

interface KnownStore {
  /** Since when each check found some problem that is present, also when it was not the same one. */
  badSince?: number;
  /** When a check found each problem that the store has now. */
  since: Record<string, number>;
  /** The codes that the operator got. They stay until all problems of the store end, or for `gone`. */
  told: string[];
  /** Since when no check found one of these codes. Absent in the memory of an older version. */
  gone?: Record<string, number>;
  /** The first check without a problem, after the operator got one. */
  goodSince?: number;
  /** The last check found no app, and the operator got this time of the deletion. It is an ISO time. */
  deletionAt?: string;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The regular check runs every 5 minutes. A check can be some seconds early. */
const SOME_SECONDS = 30_000;
/** So the second check with the same problem tells it. A fault that ends itself gives no alert. */
const PATIENCE = 5 * MINUTE - SOME_SECONDS;
/** For a store whose problem is a different one at each check. */
const PATIENCE_FOR_ANY = 15 * MINUTE - SOME_SECONDS;
/** Longer than the patience, so that a problem that comes and goes does not give an alert each time. */
const PATIENCE_FOR_END = 10 * MINUTE - SOME_SECONDS;
/** For a problem that ends while a different one stays, because that one can stay for months. */
const PATIENCE_FOR_RETURN = 60 * MINUTE - SOME_SECONDS;
/** After more than one missing check, the server was stopped, and all its work is late. */
const GAP = 12 * MINUTE;
const PATIENCE_AFTER_START = 15 * MINUTE - SOME_SECONDS;
/** `readShopStates` finds these only after the end of an import. It finds all others also during one. */
const HIDDEN_BY_IMPORT = new Set(["import_failed", "changes_late", "comparison_late"]);

/** In `told`, so that the operator also learns that a merchant stopped the deletion. */
const APP_REMOVED = "app_removed";

/** Reads only the first line. Nobody can repair the memory, so a damaged one is the same as none. */
export function parseMemory(text: string): Memory | undefined {
  try {
    const memory = JSON.parse(text.split("\n", 1)[0] ?? "");
    return typeof memory?.checkedAt === "number" && memory.stores ? memory : undefined;
  } catch {
    return undefined;
  }
}

/** An earlier time is only important when the operator has at least one day less. */
const isNews = (deletionAt: string, told?: string) =>
  !told || deletionAt > told || Date.parse(told) - Date.parse(deletionAt) >= DAY;

/**
 * Compares the stores with the last check. Gives the next memory, and one line for each problem that is
 * new, for each store that now waits for its deletion, and for each store that is good again. The lines
 * can go to other companies.
 */
export function findNews(
  states: readonly StoreState[],
  last: Memory | undefined,
  now: number,
): { memory: Memory; lines: string[] } {
  // The clock can go back. No other time in the memory is later than the one of the check.
  const isStart = !last || now - last.checkedAt > GAP || last.checkedAt > now;
  const startedAt = isStart ? now : last.startedAt;
  const orNow = (time = now) => Math.min(time, now);
  const memory: Memory = { startedAt, checkedAt: now, stores: {} };
  const problemLines: string[] = [];
  const removedLines: string[] = [];
  const goodLines: string[] = [];

  const isLongEnough = (problem: StoreProblem, since: number, badSince = now) => {
    if (problem.isDelay && now - startedAt < PATIENCE_AFTER_START) return false;
    const { patienceMinutes } = problem;
    if (patienceMinutes !== undefined) return now - since >= patienceMinutes * MINUTE;
    return now - since >= PATIENCE || now - badSince >= PATIENCE_FOR_ANY;
  };

  const byId = new Map<string, StoreState>(states.map((state) => [state.id, state]));
  for (const id of new Set([...byId.keys(), ...Object.keys(last?.stores ?? {})])) {
    // The merchant can remove the app and the store, and then the problem is gone too.
    const state = byId.get(id);
    let known: KnownStore = last?.stores[id] ?? { since: {}, told: [] };
    const deletionAt = state?.shop?.deletionAt?.toISOString();
    // The merchant can come back and leave again between two checks. The time is then a different one.
    if (deletionAt && isNews(deletionAt, known.deletionAt)) {
      // The earlier problems have no meaning now, but their end is not good news. After a restore, the
      // server can be wrong about this store, and only the operator can find that.
      known = { since: {}, told: [APP_REMOVED], deletionAt };
      removedLines.push(
        `Store ${id} has no app now (app removed). If no merchant opens one, its data goes after ${deletionAt}. After a restore, ask the merchant first, as docs/self-hosting.md tells.`,
      );
    }
    // Not `deletionAt`, because the memory of an older version does not have it.
    if (!state && known.told.includes(APP_REMOVED)) {
      // The first line already gave the time, so only the end of a late deletion is news.
      if (known.told.some((code) => code !== APP_REMOVED))
        goodLines.push(`Store ${id} is deleted.`);
      continue;
    }
    const problems = state?.problems ?? [];
    // A failed import tries again. While it runs, nobody knows if a problem that it hides is gone.
    const isOpen = state !== undefined && isImporting(state);

    const hidden = isOpen
      ? Object.entries(known.since).filter(([code]) => HIDDEN_BY_IMPORT.has(code))
      : [];
    const since: KnownStore["since"] = Object.fromEntries(hidden);
    let told = [...known.told];
    const isBad = problems.some(isPresent) || hidden.length > 0;
    const badSince = isBad ? orNow(known.badSince) : undefined;
    for (const problem of problems) {
      const { code, text, firstStep } = problem;
      since[code] = orNow(known.since[code]);
      if (told.includes(code)) continue;
      // After the first message, the operator already looks at the store.
      if (!isLongEnough(problem, since[code], told.length > 0 ? now : badSince)) continue;
      told.push(code);
      problemLines.push(`Store ${id} has a problem. ${text} First step: ${firstStep}`);
    }

    const gone: KnownStore["gone"] = {};
    for (const code of told) {
      const isKnown = known.gone?.[code] !== undefined || known.since[code] !== undefined;
      if (since[code] === undefined && isKnown) gone[code] = orNow(known.gone?.[code]);
    }
    told = told.filter((code) => now - (gone[code] ?? now) < PATIENCE_FOR_RETURN);

    if (problems.length > 0 || isOpen || deletionAt) {
      if (Object.keys(since).length > 0 || told.length > 0) {
        memory.stores[id] = {
          ...{ since, told, gone },
          ...(badSince !== undefined && { badSince }),
          // The time that the operator knows, so that small steps to an earlier time also count together.
          ...(deletionAt && known.deletionAt && { deletionAt: known.deletionAt }),
        };
      }
      continue;
    }
    if (told.length === 0) continue;
    const goodSince = orNow(known.goodSince);
    if (now - goodSince < PATIENCE_FOR_END) memory.stores[id] = { since, told, gone, goodSince };
    else goodLines.push(`Store ${id} is good again.`);
  }
  return { memory, lines: [...problemLines, ...removedLines, ...goodLines] };
}
