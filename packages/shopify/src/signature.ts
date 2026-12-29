import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * One app in the Dev Dashboard of Shopify. While an app changes its secret, it is in the list two
 * times. We send the first secret to Shopify, and accept signatures with each one.
 */
export interface AppRegistration {
  clientId: string;
  secret: string;
}

declare const shopDomainBrand: unique symbol;
/** A domain such as "example.myshopify.com" from a verified token, so a secret can go to it. */
export type ShopDomain = string & { readonly [shopDomainBrand]: true };

export class InvalidIdTokenError extends Error {
  override name = "InvalidIdTokenError";
}

export class InvalidWebhookError extends Error {
  override name = "InvalidWebhookError";
}

/** No app of ours has the secret that made the signature. */
export class WrongSignatureError extends InvalidWebhookError {
  override name = "WrongSignatureError";
}

export const CLOCK_DIFFERENCE_S = 10;
const COMPACT_JWS = /^(([\w-]+)\.([\w-]+))\.([\w-]+)$/;
const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const SHOP_ORIGIN = /^https:\/\/([a-z0-9][a-z0-9-]*\.myshopify\.com)$/;

function isSignature(
  signature: string,
  content: string | Uint8Array,
  secret: string,
  encoding: "base64" | "base64url",
): boolean {
  const expected = Buffer.from(createHmac("sha256", secret).update(content).digest(encoding));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function parseObject(json: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(json);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The caller can show the message of the error, because it contains nothing from the token. */
export function verifyIdToken(
  token: string,
  apps: readonly AppRegistration[],
  { acceptExpired = false } = {},
): { app: AppRegistration; shop: ShopDomain; userId: string; issuedAt: Date } {
  const refuse = (reason: string) => new InvalidIdTokenError(`The ID token ${reason}`);

  const [, content, header, payload, signature] = COMPACT_JWS.exec(token) ?? [];
  if (!content || !header || !payload || !signature) throw refuse("is not a compact JWS");
  const decode = (part: string) => parseObject(Buffer.from(part, "base64url").toString());
  const claims = decode(payload);
  if (!claims) throw refuse("has no claims");
  if (decode(header)?.alg !== "HS256") throw refuse("does not use HS256");

  const registrations = apps.filter(({ clientId }) => clientId === claims.aud);
  const [app] = registrations;
  if (!app) throw refuse("is for an app that this server does not have");
  if (!registrations.some(({ secret }) => isSignature(signature, content, secret, "base64url")))
    throw refuse("has no valid signature");

  const now = Date.now() / 1000;
  const { exp, nbf, dest, iss, sub } = claims;
  if (typeof exp !== "number" || (!acceptExpired && exp <= now - CLOCK_DIFFERENCE_S)) {
    throw refuse("has expired");
  }
  if (typeof nbf !== "number" || nbf > now + CLOCK_DIFFERENCE_S) throw refuse("is not valid yet");
  const shop = SHOP_ORIGIN.exec(String(dest))?.[1];
  if (!shop || iss !== `${dest}/admin`) throw refuse("is not from a Shopify store");
  if (typeof sub !== "string" || !sub) throw refuse("is not for a person");
  return { app, shop: shop as ShopDomain, userId: sub, issuedAt: new Date(nbf * 1000) };
}

/** These end the access of a store, or start its deletion. Each one has the domain of its shop. */
const TOPICS_ABOUT_THE_END = ["app/uninstalled", "shop/redact"];

/** Shopify signs only the payload. Each person who has one signed message can change the other parts. */
export interface Webhook {
  topic: string;
  clientId: string;
  /** For the topics about the end of a store, it is from the payload. */
  shop: string;
  /** Absent when the webhook has only the domain. */
  shopId: string | undefined;
  triggeredAt: Date;
  payload: Record<string, unknown>;
}

/**
 * The shop in the header of a webhook, which Shopify does not sign. Use it only to select the secrets
 * that come first.
 */
export function claimedShopOf(headers: Headers): string | undefined {
  const shop = headers.get("x-shopify-shop-domain")?.toLowerCase() ?? "";
  return SHOP_DOMAIN.test(shop) ? shop : undefined;
}

/** Not for lists and objects: one with many levels stops `String` with an error. */
const toText = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : undefined;

/** Each wrong secret needs one calculation with the full body, so the sequence is important. */
export function verifyWebhook(
  headers: Headers,
  body: Uint8Array,
  apps: readonly AppRegistration[],
): Webhook {
  const signature = headers.get("x-shopify-hmac-sha256") ?? "";
  // No header has the client ID, but only one app has the secret that made the signature.
  const app = apps.find(({ secret }) => isSignature(signature, body, secret, "base64"));
  if (!app) throw new WrongSignatureError("The webhook has no valid signature");
  const text = Buffer.from(body).toString();
  const payload = text.startsWith("{") ? parseObject(text) : undefined;
  if (!payload) throw new InvalidWebhookError("The webhook is not a JSON object");

  const topic = headers.get("x-shopify-topic") ?? "";
  const triggeredAt = new Date(headers.get("x-shopify-triggered-at") ?? "");
  const signedShop = (toText(payload.shop_domain ?? payload.myshopify_domain) ?? "").toLowerCase();
  if (TOPICS_ABOUT_THE_END.includes(topic) && !SHOP_DOMAIN.test(signedShop)) {
    throw new InvalidWebhookError("The payload does not tell the shop");
  }
  // The payload of an uninstall is the shop itself.
  const shopId = payload.shop_id ?? (topic === "app/uninstalled" ? payload.id : undefined);
  return {
    topic,
    clientId: app.clientId,
    shop: signedShop || String(headers.get("x-shopify-shop-domain")),
    shopId: toText(shopId),
    triggeredAt: Number.isNaN(triggeredAt.getTime()) ? new Date() : triggeredAt,
    payload,
  };
}
