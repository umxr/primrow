// The server of the demo. It writes no address into its log, because a search text can contain
// personal data.

import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { limitBody } from "@primrow/server/src/body-limit.ts";
import { clientOf } from "@primrow/server/src/client-address.ts";
import { createRateLimiter } from "@primrow/server/src/rate-limiter.ts";
import { Hono } from "hono";
import { createRequestHandler } from "react-router";

// Without them, each search or each rule fails, and only a visitor sees it.
const { VITE_PRIMROW_URL: primrow = "", VITE_PRIMROW_KEY, PRIMROW_SECRET_KEY } = process.env;
if (!URL.canParse(primrow) || !VITE_PRIMROW_KEY || !PRIMROW_SECRET_KEY) {
  console.error(
    "Set PRIMROW_SECRET_KEY, and build the demo with the address VITE_PRIMROW_URL and with VITE_PRIMROW_KEY.",
  );
  process.exit(1);
}

const MAX_RULE_BYTES = 10_000;
/** A browser can keep a connection open without a request. */
const MAX_STOP_MS = 5000;
const trustedProxies = Number(process.env.TRUSTED_PROXIES || 0);
/** All visitors share the limit of the secret key, so one visitor must not use all of it. */
const limitRequests = createRateLimiter({ perSecond: 5, burst: 30 });

const build = await import(new URL("./build/server/index.js", import.meta.url).href);
const answer = createRequestHandler(build, "production");

const app = new Hono();
app.use(
  "/assets/*",
  serveStatic({
    root: new URL("./build/client", import.meta.url).pathname,
    onFound: (_, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
  }),
);
app.get("/pictures/*", (c) => answer(c.req.raw));
app.use(async (c, next) => {
  const socket = getConnInfo(c).remote.address;
  const forwardedFor = c.req.header("x-forwarded-for");
  const waitS = limitRequests(clientOf({ socket, forwardedFor }, trustedProxies));
  if (waitS === 0) return next();
  c.header("Retry-After", String(Math.ceil(waitS)));
  return c.text("Too many requests. Wait some seconds, and try again.", 429);
});
app.post("/rule", limitBody(MAX_RULE_BYTES), (c) => answer(c.req.raw));
app.get("*", (c) => answer(c.req.raw));

const server = serve({ fetch: app.fetch, port: Number(process.env.PORT || 3001) }, ({ port }) =>
  console.log(`The demo listens on port ${port}`),
);
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    server.close();
    setTimeout(() => process.exit(0), MAX_STOP_MS).unref();
  });
}
