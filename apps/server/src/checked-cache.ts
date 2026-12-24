import { createRateLimiter } from "./rate-limiter.ts";

/** A change operates after this time and one query, which must be less than 10 seconds together. */
const CHECK_AGAIN_MS = 5000;
/**
 * While the database does not answer, a known value stays for one hour after its last check. The
 * shoppers thus have a search during a restart or a repair of the database.
 */
const MAX_OFFLINE_MS = 3_600_000;
const MAX_KNOWN = 10_000;
const MAX_WRONG = 1000;
/** For what this process does not know, so that random API keys cannot fill the database. */
const NEW_KEYS = { perSecond: 200, burst: 400 };

/** Nobody knows the value now. */
export class CheckError extends Error {
  override name = "CheckError";
}

interface Known<T> {
  value: T;
  checkedAt: number;
  checkAgainAt: number;
  failedAt?: number;
}

/** Replaces the entry, and removes the oldest one when the map is full. */
function keep<T>(map: Map<string, T>, key: string, value: T, max: number) {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value as string);
}

/** Also gets the value that the cache has now, so that the database can send only a new one. */
type Find<T> = (key: string, known?: T) => Promise<T | undefined>;

/**
 * Keeps the values of a database for the searches of the shoppers. Throws a CheckError when the
 * database must answer and does not.
 */
export function createCheckedCache<T extends object>(
  find: Find<T>,
  {
    isPossible = () => true,
    maxKnown = MAX_KNOWN,
  }: { isPossible?: (key: string) => boolean; maxKnown?: number } = {},
): (key: string) => Promise<T | undefined> {
  const known = new Map<string, Known<T>>();
  /** The time of the check. */
  const wrong = new Map<string, number>();
  const checks = new Map<string, Promise<T | undefined>>();
  const limitNewKeys = createRateLimiter(NEW_KEYS);

  async function check(key: string) {
    const checkedAt = performance.now();
    try {
      const value = await find(key, known.get(key)?.value);
      if (value) {
        keep(known, key, { value, checkedAt, checkAgainAt: checkedAt + CHECK_AGAIN_MS }, maxKnown);
      } else {
        known.delete(key);
        keep(wrong, key, checkedAt, MAX_WRONG);
      }
      return value;
    } catch (error) {
      const failedAt = performance.now();
      const entry = known.get(key);
      if (entry) Object.assign(entry, { failedAt, checkAgainAt: failedAt + CHECK_AGAIN_MS });
      const { code, message } = error as Error & { code?: string };
      throw new CheckError(code ?? message, { cause: error });
    }
  }

  /** Many requests with the same key wait for one query. */
  function checkOnce(key: string) {
    const active = checks.get(key);
    if (active) return active;
    if (!known.has(key) && limitNewKeys("") > 0) throw new CheckError("too many new keys");
    const next = check(key).finally(() => checks.delete(key));
    checks.set(key, next);
    return next;
  }

  return async (key) => {
    if (!isPossible(key)) return undefined;
    const now = performance.now();
    const isRecent = (time: number | undefined, ms: number) =>
      time !== undefined && now - time < ms;
    if (isRecent(wrong.get(key), CHECK_AGAIN_MS)) return undefined;
    const entry = known.get(key);
    if (entry && now < entry.checkAgainAt) return entry.value;

    const next = checkOnce(key);
    const oldValue = isRecent(entry?.checkedAt, MAX_OFFLINE_MS) ? entry?.value : undefined;
    // A database that does not answer needs seconds to fail, and the shoppers must not wait for it
    // again and again.
    if (oldValue && isRecent(entry?.failedAt, 2 * CHECK_AGAIN_MS)) {
      next.catch(() => {});
      return oldValue;
    }
    return next.catch((error) => {
      if (oldValue) return oldValue;
      throw error;
    });
  };
}
