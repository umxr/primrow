export interface Rate {
  perSecond: number;
  /** After a quiet time, this many requests can come at once. */
  burst: number;
}

/** They need 2 MB. */
const MAX_BUCKETS = 10_000;

/**
 * A token bucket for each name, in the memory of this process. The result is 0 when the request can
 * continue, and else the number of seconds until the next one can. A request can cost more than one
 * token, but not more than `burst`. With more than `maxNames`, it forgets the one that was quiet for
 * the longest time.
 */
export function createRateLimiter({ perSecond, burst }: Rate, maxNames = MAX_BUCKETS) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  const fullAfterMs = (burst / perSecond) * 1000;

  /** A full bucket is the same as no bucket, and its name can be the address of a person. */
  function forgetFull(now: number) {
    // The name that was quiet for the longest time is first.
    for (const [name, { at }] of buckets) {
      if (now - at < fullAfterMs) return;
      buckets.delete(name);
    }
  }

  function tokensOf(name: string, now: number): number {
    const last = buckets.get(name);
    return last ? Math.min(burst, last.tokens + ((now - last.at) / 1000) * perSecond) : burst;
  }

  const limit = (name: string, cost = 1): number => {
    const at = performance.now();
    forgetFull(at);
    const tokens = tokensOf(name, at);
    const isAllowed = tokens >= cost;
    buckets.delete(name);
    buckets.set(name, { tokens: isAllowed ? tokens - cost : tokens, at });
    if (buckets.size > maxNames) buckets.delete(buckets.keys().next().value as string);
    return isAllowed ? 0 : (cost - tokens) / perSecond;
  };
  return Object.assign(limit, {
    countNames: () => buckets.size,
    /** Tells the result for one token, and takes none. */
    waitS: (name: string) => Math.max(0, 1 - tokensOf(name, performance.now())) / perSecond,
    /** For a token that the request did not need. */
    giveBack: (name: string) => void limit(name, -1),
  });
}
