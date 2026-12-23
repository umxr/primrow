import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type Installation,
  InvalidIdTokenError,
  InvalidWebhookError,
  type Shopify,
} from "@primrow/shopify";
import { bodyLimit } from "hono/body-limit";

const MAX_WEBHOOK_BYTES = 1024 * 1024;

const Session = z.object({ shop: z.string() }).openapi("ShopifySession");
const Failure = z.object({ error: z.string() }).openapi("Failure");
const content = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });

const sessionRoute = createRoute({
  method: "post",
  path: "/shopify/session",
  summary: "Connect the Shopify store of the merchant who opened the app",
  security: [{ shopifyIdToken: [] }],
  responses: {
    200: { description: "The store is connected", content: content(Session) },
    401: { description: "The ID token is not valid. Get a new one", content: content(Failure) },
    502: { description: "Shopify did not give access", content: content(Failure) },
  },
});

/** `log` gets only topics and IDs. */
export function addShopifyRoutes(
  app: OpenAPIHono,
  shopify: Shopify,
  log: (message: string) => void = () => {},
) {
  app.openAPIRegistry.registerComponent("securitySchemes", "shopifyIdToken", {
    type: "http",
    scheme: "bearer",
    description: "The result of shopify.idToken() in App Bridge",
  });

  app.openapi(sessionRoute, async (c) => {
    const [, idToken = ""] = /^Bearer (\S+)$/i.exec(c.req.header("authorization") ?? "") ?? [];
    try {
      const { shop } = await shopify.openApp(idToken);
      return c.json({ shop }, 200);
    } catch (error) {
      if (!(error instanceof InvalidIdTokenError)) throw error;
      c.header("X-Shopify-Retry-Invalid-Session-Request", "1");
      return c.json({ error: error.message }, 401);
    }
  });

  // Not in the API description, because only Shopify can sign a request to this route.
  app.post("/shopify/webhooks", bodyLimit({ maxSize: MAX_WEBHOOK_BYTES }), async (c) => {
    try {
      const body = new Uint8Array(await c.req.arrayBuffer());
      const { topic, shopId } = await shopify.receiveWebhook(c.req.raw.headers, body);
      log(`Shopify webhook ${topic} for shop ${shopId ?? "without an ID"}`);
      return c.body(null, 200);
    } catch (error) {
      if (!(error instanceof InvalidWebhookError)) throw error;
      return c.json({ error: error.message }, 401);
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
