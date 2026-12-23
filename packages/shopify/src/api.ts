import { setTimeout as sleep } from "node:timers/promises";
import {
  type AppRegistration,
  InvalidIdTokenError,
  parseObject,
  type ShopDomain,
} from "./signature.ts";

const API_VERSION = "2026-10";
const TIMEOUT_MS = 5000;
const RETRY_DELAYS_MS = [200, 1000];

/** Shopify did not answer, or gave an answer that we cannot use. The message contains no data. */
export class ShopifyError extends Error {
  override name = "ShopifyError";
  /** The HTTP status. Absent when there was no complete answer. */
  readonly status: number | undefined;
  /** The error code of a refused token, such as "invalid_grant". */
  readonly reason: string | undefined;

  constructor(message: string, status?: number, reason?: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }

  get isTransient(): boolean {
    return this.status === undefined || this.status === 429 || this.status >= 500;
  }
}

/** The tokens of one installation, as Shopify gives them for an ID token or a refresh token. */
export interface Grant {
  accessToken: string;
  refreshToken: string;
  expiresInMs: number;
  scopes: string[];
}

async function post(
  shop: ShopDomain,
  path: string,
  body: string | URLSearchParams,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  try {
    const response = await fetch(`https://${shop}${path}`, {
      method: "POST",
      headers: { accept: "application/json", ...headers },
      body,
      // A redirect must not take a token or a secret to a different server.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    // A failure can come without JSON, but its status is still an answer.
    return { status: response.status, body: response.ok ? JSON.parse(text) : parseObject(text) };
  } catch (error) {
    const { name, cause } = error as Error & { cause?: { code?: string } };
    throw new ShopifyError(`Shopify did not answer: ${cause?.code ?? name}`);
  }
}

async function requestGrant(
  shop: ShopDomain,
  { clientId, secret }: AppRegistration,
  parameters: Record<string, string>,
): Promise<Grant> {
  const { status, body } = await post(
    shop,
    "/admin/oauth/access_token",
    new URLSearchParams({ client_id: clientId, client_secret: secret, ...parameters }),
  );
  const { access_token, refresh_token, expires_in, scope, error } = (body ?? {}) as Record<
    string,
    unknown
  >;
  if (status !== 200) {
    const reason = /^\w{1,50}$/.exec(typeof error === "string" ? error : "")?.[0];
    const message = `Shopify refused a token with ${status}: ${reason ?? "no reason"}`;
    throw new ShopifyError(message, status, reason);
  }
  if (
    typeof access_token !== "string" ||
    typeof refresh_token !== "string" ||
    typeof expires_in !== "number" ||
    typeof scope !== "string"
  ) {
    throw new ShopifyError("Shopify gave a token without a necessary field", status);
  }
  return {
    accessToken: access_token,
    refreshToken: refresh_token,
    expiresInMs: expires_in * 1000,
    scopes: scope.split(",").filter(Boolean),
  };
}

/** Shopify accepts the same request again after a failure, also when only the answer got lost. */
async function withRetries<T>(request: () => Promise<T>): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof ShopifyError && error.isTransient)) throw error;
      await sleep(delay);
    }
  }
  return request();
}

/** Shopify gives these for a wrong secret and a wrong client ID. A new ID token cannot help. */
const WRONG_SETTINGS = ["invalid_request", "application_cannot_be_found"];

export async function exchangeIdToken(
  shop: ShopDomain,
  app: AppRegistration,
  idToken: string,
): Promise<Grant> {
  try {
    return await withRetries(() =>
      requestGrant(shop, app, {
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: idToken,
        subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
        requested_token_type: "urn:shopify:params:oauth:token-type:offline-access-token",
        expiring: "1",
      }),
    );
  } catch (error) {
    if (
      error instanceof ShopifyError &&
      error.status === 400 &&
      !WRONG_SETTINGS.includes(error.reason ?? "")
    ) {
      throw new InvalidIdTokenError("Shopify did not accept the ID token");
    }
    throw error;
  }
}

export function refreshGrant(
  shop: ShopDomain,
  app: AppRegistration,
  refreshToken: string,
): Promise<Grant> {
  return withRetries(() =>
    requestGrant(shop, app, { grant_type: "refresh_token", refresh_token: refreshToken }),
  );
}

export async function requestGraphql<T>(
  shop: ShopDomain,
  accessToken: string,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const { status, body } = await post(
    shop,
    `/admin/api/${API_VERSION}/graphql.json`,
    JSON.stringify({ query, variables }),
    { "content-type": "application/json", "x-shopify-access-token": accessToken },
  );
  if (status !== 200) throw new ShopifyError(`Shopify refused a query with ${status}`, status);
  const { data, errors } = body as { data?: T; errors?: { extensions?: { code?: string } }[] };
  if (errors || !data) {
    // The text of an error can contain the data of the query, but its code cannot.
    const codes = errors?.map((error) => error.extensions?.code ?? "no code") ?? ["no data"];
    throw new ShopifyError(`Shopify refused a query: ${codes.join(", ")}`, status);
  }
  return data;
}
