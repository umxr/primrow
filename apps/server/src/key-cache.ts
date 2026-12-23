import { hasKeyFormat, type KeyOwner, type Keys } from "@primrow/core";
import { createRateLimiter } from "./rate-limiter.ts";

/** A deleted key stops after this time and one query, which must be less than 10 seconds together. */
const CHECK_AGAIN_MS = 5000;
/**
 * While the database does not answer, a known key continues for one hour after its last check. The
 * shoppers thus have a search during a restart or a repair of the database.
 */
const MAX_OFFLINE_MS = 3_600_000;
const MAX_KNOWN = 10_000;
const MAX_WRONG = 1000;
/** For the keys that this process does not know, so that random keys cannot fill the database. */
const NEW_KEYS = { perSecond: 200, burst: 400 };

/** Nobody knows now if the key is valid. */
export class KeyCheckError extends Error {
  override name = "KeyCheckError";
}

interface KnownKey {
  owner: KeyOwner;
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

/** Throws a KeyCheckError when the database must answer and does not. */
export function createKeyCache(findOwner: Keys["findOwner"]): Keys["findOwner"] {
  const known = new Map<string, KnownKey>();
  /** The time of the check. */
  const wrong = new Map<string, number>();
  const checks = new Map<string, Promise<KeyOwner | undefined>>();
  const limitNewKeys = createRateLimiter(NEW_KEYS);

  async function check(key: string) {
    const checkedAt = performance.now();
    try {
      const owner = await findOwner(key);
      if (owner) {
        keep(known, key, { owner, checkedAt, checkAgainAt: checkedAt + CHECK_AGAIN_MS }, MAX_KNOWN);
      } else {
        known.delete(key);
        keep(wrong, key, checkedAt, MAX_WRONG);
      }
      return owner;
    } catch (error) {
      const failedAt = performance.now();
      const entry = known.get(key);
      if (entry) Object.assign(entry, { failedAt, checkAgainAt: failedAt + CHECK_AGAIN_MS });
      const { code, message } = error as Error & { code?: string };
      throw new KeyCheckError(code ?? message, { cause: error });
    }
  }

  /** Many requests with the same key wait for one query. */
  function checkOnce(key: string) {
    const active = checks.get(key);
    if (active) return active;
    if (!known.has(key) && limitNewKeys("") > 0) throw new KeyCheckError("too many new keys");
    const next = check(key).finally(() => checks.delete(key));
    checks.set(key, next);
    return next;
  }

  return async (key) => {
    if (!hasKeyFormat(key)) return undefined;
    const now = performance.now();
    const isRecent = (time: number | undefined, ms: number) =>
      time !== undefined && now - time < ms;
    if (isRecent(wrong.get(key), CHECK_AGAIN_MS)) return undefined;
    const entry = known.get(key);
    if (entry && now < entry.checkAgainAt) return entry.owner;

    const next = checkOnce(key);
    const offlineOwner = isRecent(entry?.checkedAt, MAX_OFFLINE_MS) ? entry?.owner : undefined;
    // A database that does not answer needs seconds to fail, and the shoppers must not wait for it
    // again and again.
    if (offlineOwner && isRecent(entry?.failedAt, 2 * CHECK_AGAIN_MS)) {
      next.catch(() => {});
      return offlineOwner;
    }
    return next.catch((error) => {
      if (offlineOwner) return offlineOwner;
      throw error;
    });
  };
}
