// The server of the demo. It writes no address into its log, because a search text can contain
// personal data.

import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { limitBody } from "@primrow/server/src/body-limit.ts";
import { clientOf } from "@primrow/server/src/client-address.ts";
import { createRateLimiter } from "@primrow/server/src/rate-limiter.ts";
import { Hono, type MiddlewareHandler } from "hono";
import { compress } from "hono/compress";
import { createRequestHandler } from "react-router";
import { BASE } from "./address.ts";

const MAX_RULE_BYTES = 10_000;
/** A browser can keep a connection open without a request. */
const MAX_STOP_MS = 5000;

function stop(reason: string): never {
  console.error(reason);
  process.exit(1);
}
// Without them, each search or each rule fails, and only a visitor sees it.
const { VITE_PRIMROW_URL: primrow = "", VITE_PRIMROW_KEY, PRIMROW_SECRET_KEY } = process.env;
if (!/^https?:\/\/./.test(primrow) || !URL.canParse(primrow)) {
  stop("Build the demo with VITE_PRIMROW_URL. It must start with https:// or http://.");
}
// The pages show the public key to all people, so a secret key in its place is a leak.
if (!VITE_PRIMROW_KEY?.startsWith("pk_")) {
  stop("Build the demo with VITE_PRIMROW_KEY, the public key of the store. It starts with pk_.");
}
if (!PRIMROW_SECRET_KEY?.startsWith("sk_")) {
  stop("Set PRIMROW_SECRET_KEY, the secret key of the store. It starts with sk_.");
}
const trustedProxies = Number(process.env.TRUSTED_PROXIES || 0);
if (!Number.isInteger(trustedProxies) || trustedProxies < 0) {
  stop("TRUSTED_PROXIES must be the number of proxies in front of the demo, for example 1.");
}

/**
 * All visitors share the 100 requests each second of the secret key. Only the first page of a visit
 * and the rules use it. For all other searches, the browser asks Primrow with the public key.
 */
const limitRequests = createRateLimiter({ perSecond: 2, burst: 20 });
const limitPictures = createRateLimiter({ perSecond: 50, burst: 200 });

const build = await import(new URL("./build/server/index.js", import.meta.url).href);
const answer = createRequestHandler(build, "production");
// The build has the path in each address, but the addresses of the pictures come from this setting.
if (build.basename !== (BASE || "/")) {
  stop(
    `Start the demo with the VITE_DEMO_URL of its build. The path of the build is ${build.basename}.`,
  );
}

function limitWith(limit: typeof limitRequests): MiddlewareHandler {
  return async (c, next) => {
    const socket = getConnInfo(c).remote.address;
    const forwardedFor = c.req.header("x-forwarded-for");
    const waitS = limit(clientOf({ socket, forwardedFor }, trustedProxies));
    if (waitS === 0) return next();
    c.header("Retry-After", String(Math.ceil(waitS)));
    return c.text("Too many requests. Wait some seconds, and try again.", 429);
  };
}

const app = new Hono().basePath(build.basename);
app.use(compress());
app.use(async (c, next) => {
  try {
    decodeURIComponent(new URL(c.req.url).pathname);
  } catch {
    // React Router writes such an address into the log.
    return c.text("This address is not correct.", 400);
  }
  return next();
});
app.use(
  "/assets/*",
  serveStatic({
    root: new URL("./build/client", import.meta.url).pathname,
    rewriteRequestPath: (path) => path.slice(BASE.length),
    onFound: (_, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
  }),
);
app.get("/pictures/*", limitWith(limitPictures), (c) => answer(c.req.raw));
app.use(limitWith(limitRequests));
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
