import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { InvalidWebhookError, verifyWebhook } from "./signature.ts";

const app = { clientId: "app", secret: "secret" };
const shop = "snow.myshopify.com";
function verify(topic: string, body: string) {
  const signature = createHmac("sha256", app.secret).update(body).digest("base64");
  const headers = new Headers({
    "x-shopify-topic": topic,
    "x-shopify-shop-domain": shop,
    "x-shopify-hmac-sha256": signature,
  });
  return verifyWebhook(headers, Buffer.from(body), [app]);
}

it("reads the shop and its ID from the payload", () => {
  const uninstall = `{"id":7,"myshopify_domain":"Other.myshopify.com"}`;
  expect(verify("app/uninstalled", uninstall)).toMatchObject({
    shop: "other.myshopify.com",
    shopId: "7",
  });
  expect(verify("products/update", `{"id":8}`)).toMatchObject({ shop, shopId: undefined });
});

it("uses no ID and no domain with many levels", () => {
  const deep = `${"[".repeat(200_000)}${"]".repeat(200_000)}`;
  const { shopId } = verify("app/uninstalled", `{"id":${deep},"myshopify_domain":"${shop}"}`);
  expect(shopId).toBeUndefined();
  expect(verify("shop/redact", `{"shop_id":${deep},"shop_domain":"${shop}"}`).shopId).toBe(
    undefined,
  );
  expect(() => verify("shop/redact", `{"shop_domain":${deep}}`)).toThrow(InvalidWebhookError);
});
