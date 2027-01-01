import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import type { StoreId } from "@primrow/core";
import {
  IMPORT_FAILURES,
  type Installation,
  InvalidIdTokenError,
  InvalidWebhookError,
  type Shopify,
  THEME_STATES,
  WrongSignatureError,
} from "@primrow/shopify";
import type { Context } from "hono";
import type { PersonLogin } from "./api.ts";
import { BillingAnswer } from "./billing.ts";
import { createBodyReader, readBody } from "./body-reader.ts";
import { clientOfRequest, siteOf } from "./client-address.ts";
import { bearerTokenOf, content, Failure } from "./http.ts";
import { createWrongLimiter } from "./wrong-limiter.ts";

const MAX_WEBHOOK_BYTES = 1024 * 1024;
/** All webhooks together. The signature is of the full body, so the server must read it first. */
export const MAX_WEBHOOKS_BYTES = 40 * MAX_WEBHOOK_BYTES;
const Session = z
  .object({
    shop: z.string(),
    needsSteps: z.boolean().openapi({
      description:
        "False when the necessary first steps are complete, or when this person closed the list",
    }),
    stop: BillingAnswer.optional().openapi({
      description:
        "What Shopify told last about the plan. Only present while shoppers get no products from Primrow because of the plan",
    }),
  })
  .openapi("ShopifySession");
const ImportCount = z.object({
  imported: z.number().int(),
  skipped: z.number().int().openapi({
    description: "The items that shoppers cannot see, or that Primrow could not save",
  }),
});
const ImportStatus = z
  .object({
    state: z.enum(["running", "done", "failed"]).openapi({
      description:
        "`done` when the catalog is complete and the store has a search index. The last products can come into it some seconds later",
    }),
    reason: z
      .enum(IMPORT_FAILURES)
      .optional()
      .openapi({ description: "Only a failed import has it" }),
    products: ImportCount,
    collections: ImportCount,
  })
  .openapi("ShopifyImport");
const Theme = z
  .object({
    state: z.enum(THEME_STATES).openapi({
      description:
        "`live` when the shoppers got products through the theme, and `connected` before that",
    }),
  })
  .openapi("ShopifyTheme");
const ID_TOKEN = "shopifyIdToken";

const sessionRoute = createRoute({
  method: "post",
  path: "/shopify/session",
  summary: "Connect the Shopify store of the merchant who opened the app",
  security: [{ [ID_TOKEN]: [] }],
  responses: {
    200: { description: "The store is connected", content: content(Session) },
    401: { description: "The ID token is not valid. Get a new one", content: content(Failure) },
    502: { description: "Shopify did not give access", content: content(Failure) },
  },
});

const importRoute = createRoute({
  method: "get",
  path: "/shopify/import",
  summary: "Tell the progress of the import of the catalog",
  security: [{ [ID_TOKEN]: [] }],
  responses: {
    200: { description: "The last import of the store", content: content(ImportStatus) },
    401: { description: "The ID token is not valid. Get a new one", content: content(Failure) },
    404: { description: "The store has no import. Open a session", content: content(Failure) },
  },
});

const themeRoute = createRoute({
  method: "get",
  path: "/shopify/theme",
  summary: "Tell if the blocks of the theme can use this server",
  security: [{ [ID_TOKEN]: [] }],
  responses: {
    200: { description: "The state of the connection", content: content(Theme) },
    401: { description: "The ID token is not valid. Get a new one", content: content(Failure) },
    404: { description: "The app is not installed. Open a session", content: content(Failure) },
    502: { description: "Shopify does not answer", content: content(Failure) },
  },
});

const closeStepsRoute = createRoute({
  method: "delete",
  path: "/shopify/first-steps",
  summary: "Close the list of the first steps for the person who asks",
  security: [{ [ID_TOKEN]: [] }],
  responses: {
    204: { description: "The page does not show the list again" },
    401: { description: "The ID token is not valid. Get a new one", content: content(Failure) },
  },
});

/** Tells if shoppers can search in the store. Rejects when the engine does not answer. */
export type HasIndex = (storeId: StoreId) => Promise<boolean>;

const idTokenOf = (c: Context) => bearerTokenOf(c) ?? "";

export const shopifyLogin = (shopify: Shopify): PersonLogin => ({
  scheme: ID_TOKEN,
  isOutsidePlatform: false,
  findPerson: (c) =>
    shopify.findPerson(idTokenOf(c)).catch((error) => {
      if (error instanceof InvalidIdTokenError) return undefined;
      throw error;
    }),
});

/** The header tells App Bridge to get a new ID token. */
function refuseIdToken(c: Context, error: unknown) {
  if (!(error instanceof InvalidIdTokenError)) throw error;
  c.header("X-Shopify-Retry-Invalid-Session-Request", "1");
  return c.json({ error: error.message }, 401);
}

interface ShopifyRouteOptions {
  trustedProxies?: number | undefined;
  /** Gets only topics and IDs. */
  log?: ((message: string) => void) | undefined;
  hasIndex?: HasIndex | undefined;
}

export function addShopifyRoutes(
  app: OpenAPIHono,
  shopify: Shopify,
  { trustedProxies, log = () => {}, hasIndex = async () => true }: ShopifyRouteOptions = {},
) {
  app.use("/shopify/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.openAPIRegistry.registerComponent("securitySchemes", ID_TOKEN, {
    type: "http",
    scheme: "bearer",
    description: "The result of shopify.idToken() in App Bridge",
  });

  app.openapi(sessionRoute, async (c) => {
    try {
      const { shop } = await shopify.openApp(idTokenOf(c));
      const [needsSteps, stop] = await Promise.all([
        shopify.needsSteps(idTokenOf(c)),
        shopify.findStopWithoutPlan(idTokenOf(c)),
      ]);
      return c.json({ shop, needsSteps, ...(stop && { stop }) }, 200);
    } catch (error) {
      return refuseIdToken(c, error);
    }
  });

  app.openapi(importRoute, async (c) => {
    try {
      const found = await shopify.readImport(shopify.verifyIdToken(idTokenOf(c)));
      if (!found) return c.json({ error: "The store has no import" }, 404);
      const { storeId, ...status } = found;
      // Without an answer of the engine, the page tells this problem in a different place.
      const isLate = status.state === "done" && !(await hasIndex(storeId).catch(() => true));
      return c.json(isLate ? { ...status, state: "running" as const } : status, 200);
    } catch (error) {
      return refuseIdToken(c, error);
    }
  });

  app.openapi(themeRoute, async (c) => {
    try {
      const state = await shopify.readThemeState(shopify.verifyIdToken(idTokenOf(c)));
      return state ? c.json({ state }, 200) : c.json({ error: "The app is not installed" }, 404);
    } catch (error) {
      return refuseIdToken(c, error);
    }
  });

  app.openapi(closeStepsRoute, async (c) => {
    try {
      await shopify.closeSteps(idTokenOf(c));
      return c.body(null, 204);
    } catch (error) {
      return refuseIdToken(c, error);
    }
  });

  const webhooks = createBodyReader({ total: MAX_WEBHOOKS_BYTES, perOwner: Infinity });
  /**
   * Each wrong signature needs one calculation for each app. All shops share the addresses of Shopify,
   * also those of the apps of other companies. Thus this never refuses a webhook with the correct
   * signature of an app that is on its shop.
   */
  const limitWrongSignatures = createWrongLimiter();
  // Not in the API description, because only Shopify can sign a request to this route.
  app.post("/shopify/webhooks", async (c) => {
    const client = clientOfRequest(c, trustedProxies);
    const readWaitS = () => (client === undefined ? 0 : limitWrongSignatures.waitS(client));
    const refuse = (waitS: number) => {
      c.header("Retry-After", String(Math.ceil(waitS)));
      return c.json({ error: "Too many webhooks with a wrong signature" }, 429);
    };
    const first = await shopify.findWebhookApps(c.req.raw.headers);
    const earlyWaitS = readWaitS();
    if (first.length === 0 && earlyWaitS > 0) return refuse(earlyWaitS);
    // Shopify sends a refused webhook again.
    const read = await readBody(c, webhooks, {
      owner: siteOf(client ?? ""),
      maxSize: MAX_WEBHOOK_BYTES,
    });
    if ("refusal" in read) return read.refusal;
    let waitS = 0;
    try {
      const body = new Uint8Array(await c.req.arrayBuffer());
      // Many can arrive together, so look again immediately before the calculations.
      waitS = readWaitS();
      const { topic, shopId } = await shopify.receiveWebhook(c.req.raw.headers, body, {
        first,
        onlyFirst: waitS > 0,
      });
      // The webhooks for products and collections have no ID of the shop, and there are very many.
      if (shopId) log(`Shopify webhook ${topic} for shop ${shopId}`);
      return c.body(null, 200);
    } catch (error) {
      if (!(error instanceof InvalidWebhookError)) throw error;
      if (error instanceof WrongSignatureError && client !== undefined) {
        // It can be correct for an app that is not on this shop. Shopify then sends it again.
        if (waitS > 0) return refuse(waitS);
        limitWrongSignatures(client);
      }
      return c.json({ error: error.message }, 401);
    } finally {
      read.end();
    }
  });
}

/** Shopify opens the app at `/` in a frame of its admin, with an ID token in the query. */
export function addEmbeddedPage(app: OpenAPIHono, shopify: Shopify, adminDir: string) {
  const installationOf = (idToken: string): Installation | undefined => {
    try {
      // A reload of the frame sends the first ID token again. App Bridge then gets a new one.
      return shopify.verifyIdToken(idToken, { acceptExpired: true });
    } catch {
      return undefined;
    }
  };

  app.get("/", async (c, next) => {
    const installation = installationOf(c.req.query("id_token") ?? "");
    if (!installation) return next();
    const { clientId, shop } = installation;
    const page = await readFile(join(adminDir, "index.html"), "utf8");
    c.header(
      "Content-Security-Policy",
      `frame-ancestors https://${shop} https://admin.shopify.com`,
    );
    c.header("Cache-Control", "no-store");
    return c.html(
      page.replace(
        "<head>",
        `<head>
    <meta name="shopify-api-key" content="${clientId}" />
    <script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>`,
      ),
    );
  });
}
