import { siteOf } from "./client-address.ts";
import { createRateLimiter } from "./rate-limiter.ts";

const PER_CLIENT = { perSecond: 10, burst: 100 };
/** Smaller than the limit of all new keys, so that one customer of a provider cannot use it up. */
const PER_SITE = { perSecond: 40, burst: 200 };

/**
 * Counts the wrong keys, sessions or signatures of a client and of its site. The result is 0 when one
 * more can come, and else the number of seconds until then.
 */
export function createWrongLimiter() {
  const limitClient = createRateLimiter(PER_CLIENT);
  const limitSite = createRateLimiter(PER_SITE);
  // With IPv4, the site has the same name. Its limit is larger, so it changes nothing.
  const waitS = (client: string) =>
    Math.max(limitClient.waitS(client), limitSite.waitS(siteOf(client)));

  const limit = (client: string): number => {
    const wait = waitS(client);
    if (wait > 0) return wait;
    limitClient(client);
    limitSite(siteOf(client));
    return 0;
  };
  return Object.assign(limit, {
    /** Tells the result, and counts nothing. */
    waitS,
    /** For something that was correct. */
    giveBack(client: string) {
      limitClient.giveBack(client);
      limitSite.giveBack(siteOf(client));
    },
  });
}
