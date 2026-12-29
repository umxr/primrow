import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { every } from "hono/combine";
import { type BodyMemory, createBodyMemory } from "./body-memory.ts";

const RETRY_AFTER_S = 1;
/** Most clients tell the length, so the few others share this. */
const WITHOUT_LENGTH_BYTES = 64_000_000;
const withoutLength = createBodyMemory({
  total: WITHOUT_LENGTH_BYTES,
  perOwner: WITHOUT_LENGTH_BYTES,
});

/**
 * Refuses a larger body with status 413. `bodyLimit` of Hono starts to read the body before it
 * refuses it. The server then closes the connection some time later, and the next request of the
 * client on this connection fails. Thus the first check looks only at the length in the header.
 * See https://github.com/honojs/node-server/issues/435.
 *
 * It reads a body without a length immediately, before the server knows the client. So these bodies
 * share one memory, and each one counts with its largest possible size.
 */
export function limitBody(maxSize: number): MiddlewareHandler {
  const onError = (c: Context) => c.json({ error: "The request is too large" }, 413);
  return every(
    async (c, next) =>
      Number(c.req.header("content-length") ?? 0) > maxSize ? onError(c) : next(),
    async (c, next) => {
      const hasLength = c.req.header("content-length") && !c.req.header("transfer-encoding");
      return hasLength || !c.req.raw.body ? next() : holdBody(c, withoutLength, maxSize, next);
    },
    bodyLimit({ maxSize, onError }),
  );
}

/** Counts the body until the answer is ready, or refuses it before the server reads it. */
export async function holdBody(
  c: Context,
  memory: BodyMemory,
  bytes: number,
  next: () => Promise<void>,
) {
  const end = memory.hold("", bytes);
  if (typeof end === "string") {
    c.header("Retry-After", String(RETRY_AFTER_S));
    return c.json({ error: "The service is busy. Try again later." }, 503);
  }
  try {
    await next();
  } finally {
    end();
  }
}
