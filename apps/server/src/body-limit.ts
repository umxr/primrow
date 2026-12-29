import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { every } from "hono/combine";

/**
 * Refuses a larger body with status 413. `bodyLimit` of Hono starts to read the body before it
 * refuses it. The server then closes the connection some time later, and the next request of the
 * client on this connection fails. Thus the first check looks only at the length in the header.
 * See https://github.com/honojs/node-server/issues/435.
 */
export function limitBody(maxSize: number): MiddlewareHandler {
  const onError = (c: Context) => c.json({ error: "The request is too large" }, 413);
  return every(
    async (c, next) =>
      Number(c.req.header("content-length") ?? 0) > maxSize ? onError(c) : next(),
    bodyLimit({ maxSize, onError }),
  );
}
