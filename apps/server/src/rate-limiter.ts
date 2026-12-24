export interface Rate {
  perSecond: number;
  /** After a quiet time, this many requests can come at once. */
  burst: number;
}

const MAX_BUCKETS = 10_000;

/**
 * A token bucket for each name, in the memory of this process. The result is 0 when the request can
 * continue, and else the number of seconds until the next one can.
 */
export function createRateLimiter({ perSecond, burst }: Rate) {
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

  const limit = (name: string): number => {
    const at = performance.now();
    forgetFull(at);
    const last = buckets.get(name) ?? { tokens: burst, at };
    const tokens = Math.min(burst, last.tokens + ((at - last.at) / 1000) * perSecond);
    const isAllowed = tokens >= 1;
    buckets.delete(name);
    buckets.set(name, { tokens: isAllowed ? tokens - 1 : tokens, at });
    if (buckets.size > MAX_BUCKETS) buckets.delete(buckets.keys().next().value as string);
    return isAllowed ? 0 : (1 - tokens) / perSecond;
  };
  return Object.assign(limit, { countNames: () => buckets.size });
}
