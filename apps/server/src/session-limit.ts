import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { keep, WRONG_KEYS } from "./checked-cache.ts";
import { clientOfRequest } from "./client-address.ts";
import { createRateLimiter } from "./rate-limiter.ts";

const MAX_KNOWN = 10_000;

export type SessionLimit = ReturnType<typeof createSessionLimit>;

/**
 * Limits the wrong sessions of each address, because the database must examine each one. The sessions
 * that this process knows have no limit, so a person can continue while a different client at the same
 * address sends wrong ones. The database still examines them at each request. A session that ended stays
 * in the memory, because it costs no more than a correct one.
 */
export function createSessionLimit(trustedProxies: number | undefined) {
  const known = new Map<string, true>();
  const limitWrong = createRateLimiter(WRONG_KEYS);
  const remember = (session: string) => keep(known, session, true, MAX_KNOWN);

  return {
    /** For a new session. */
    remember,
    /**
     * Reads something with the session, and `read` gives undefined for a wrong one. Throws an
     * HTTPException when the address sent too many wrong ones.
     */
    async use<T>(
      c: Context,
      session: string,
      read: () => Promise<T | undefined>,
    ): Promise<T | undefined> {
      const client = known.has(session) ? undefined : clientOfRequest(c, trustedProxies);
      if (client !== undefined) {
        const waitS = limitWrong(client);
        if (waitS > 0) {
          c.header("Retry-After", String(Math.ceil(waitS)));
          throw new HTTPException(429, { message: "Too many wrong sessions" });
        }
      }
      const result = await read();
      if (result === undefined) return undefined;
      if (client !== undefined) limitWrong.giveBack(client);
      remember(session);
      return result;
    },
  };
}
