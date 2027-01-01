import { serveStatic } from "@hono/node-server/serve-static";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { type Shopify, ShopifyError } from "@primrow/shopify";
import { HTTPException } from "hono/http-exception";
import { type ApiDependencies, addApi } from "./api.ts";
import { refuseInput } from "./http.ts";
import { createSessionLimit } from "./session-limit.ts";
import { addEmbeddedPage, addShopifyRoutes, type HasIndex, shopifyLogin } from "./shopify.ts";
import { addSignInRoutes, type SignInDependencies, sessionLogin } from "./sign-in.ts";

/** Resolves when the dependency is available. Rejects when it is not. */
export type DependencyCheck = () => Promise<void>;

export interface AppDependencies {
  checks: Record<string, DependencyCheck>;
  onCheckError?: (name: string, error: unknown) => void;
  checkTimeoutMs?: number;
  /** Folder with the built admin application. */
  adminDir?: string | undefined;
  shopify?: Shopify | undefined;
  hasIndex?: HasIndex | undefined;
  api?: Pick<
    ApiDependencies,
    | "keys"
    | "people"
    | "markets"
    | "catalog"
    | "ruleSets"
    | "events"
    | "reports"
    | "usage"
    | "engine"
    | "turns"
    | "collectionOrders"
    | "orderTracking"
    | "billing"
    | "webhooks"
    | "webhooksToPrivate"
    | "trustedProxies"
    | "maxEventsPerDay"
  >;
  /** For people who come without a platform. */
  signIn?: Pick<SignInDependencies, "signIn" | "sendEmail" | "google" | "publicUrl"> | undefined;
  log?: (message: string) => void;
  onError?: (error: Error) => void;
}

const Readiness = z
  .object({
    ready: z.boolean(),
    dependencies: z.record(z.string(), z.enum(["up", "down"])),
  })
  .openapi("Readiness");

const json = { "application/json": { schema: Readiness } };

const healthRoute = createRoute({
  method: "get",
  path: "/healthz",
  summary: "Tell if the server process operates",
  responses: { 200: { description: "The process operates" } },
});

const readyRoute = createRoute({
  method: "get",
  path: "/readyz",
  summary: "Tell if the server and its dependencies can process requests",
  responses: {
    200: { description: "All dependencies are available", content: json },
    503: { description: "One or more dependencies are not available", content: json },
  },
});

function withTimeout<T>(check: () => Promise<T>, ms: number): Promise<T> {
  const { promise, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error(`No answer after ${ms} ms`)), ms);
  return Promise.race([check(), promise]).finally(() => clearTimeout(timer));
}

/** Tells it one time, and without the address. */
function warnAboutProxy(app: OpenAPIHono, log: (message: string) => void = () => {}) {
  let isTold = false;
  app.use(async (c, next) => {
    if (!isTold && c.req.header("x-forwarded-for") !== undefined) {
      isTold = true;
      log(
        "A request has the header X-Forwarded-For, but the setting TRUSTED_PROXIES is absent. Set it to the number of proxies in front of the server, or to 0 when there is none. Until then, the server cannot see who sends a request: all shoppers of a store share one limit, and one client can use it up.",
      );
    }
    await next();
  });
}

export function createApp({
  checks,
  onCheckError,
  checkTimeoutMs = 2000,
  adminDir,
  shopify,
  hasIndex,
  api,
  signIn,
  log,
  onError,
}: AppDependencies) {
  const app = new OpenAPIHono({ defaultHook: refuseInput });

  app.notFound((c) => c.json({ error: "This address does not exist" }, 404));
  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return c.json({ error: error.message || "The request is not valid" }, error.status);
    }
    onError?.(error);
    return error instanceof ShopifyError
      ? c.json({ error: "Shopify did not give the necessary data. Try again later." }, 502)
      : c.json({ error: "The server has a problem. Try again later." }, 500);
  });

  // No other site can show our pages in a frame. The page in the Shopify admin replaces this.
  app.use(async (c, next) => {
    c.header("Content-Security-Policy", "frame-ancestors 'none'");
    c.header("X-Content-Type-Options", "nosniff");
    // Not "no-referrer": the browser then hides the origin, and the server refuses the forms of our pages.
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    await next();
  });

  const trustedProxies = api?.trustedProxies;
  if (api && trustedProxies === undefined) warnAboutProxy(app, log);

  app.openapi(healthRoute, (c) => c.body(null, 200));

  app.openapi(readyRoute, async (c) => {
    const entries = await Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        try {
          await withTimeout(check, checkTimeoutMs);
          return [name, "up"] as const;
        } catch (error) {
          onCheckError?.(name, error);
          return [name, "down"] as const;
        }
      }),
    );
    const ready = entries.every(([, status]) => status === "up");
    return c.json({ ready, dependencies: Object.fromEntries(entries) }, ready ? 200 : 503);
  });

  const sessionLimit = createSessionLimit(trustedProxies);
  if (shopify) {
    addShopifyRoutes(app, shopify, {
      ...{ trustedProxies, log },
      // The page of the merchant waits for this answer.
      hasIndex: hasIndex && ((storeId) => withTimeout(() => hasIndex(storeId), checkTimeoutMs)),
    });
  }
  if (signIn) {
    const nameStores: SignInDependencies["nameStores"] = async (ids) =>
      shopify?.nameStores(ids) ?? new Map();
    addSignInRoutes(app, { ...signIn, sessionLimit, nameStores, trustedProxies, log });
  }
  if (api) {
    const logins = [
      ...(shopify ? [shopifyLogin(shopify)] : []),
      ...(signIn ? [sessionLogin({ ...signIn, sessionLimit })] : []),
    ];
    addApi(app, { ...api, logins, log });
  }

  let description: string | undefined;
  app.get("/openapi.json", (c) => {
    // The routes do not change after the start, and this needs some milliseconds.
    description ??= JSON.stringify(
      app.getOpenAPI31Document({
        openapi: "3.1.0",
        info: { title: "Primrow API", version: "0.0.0" },
      }),
    );
    return c.body(description, 200, { "Content-Type": "application/json" });
  });

  if (adminDir) {
    if (shopify) addEmbeddedPage(app, shopify, adminDir);
    app.use("/*", serveStatic({ root: adminDir }));
  }

  return app;
}
