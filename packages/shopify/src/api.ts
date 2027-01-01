import { setTimeout as sleep } from "node:timers/promises";
import type { NewPerson } from "@primrow/core";
import {
  type AppRegistration,
  InvalidIdTokenError,
  parseObject,
  type ShopDomain,
} from "./signature.ts";

const API_VERSION = "2026-10";
/** The Partner API has its own versions. */
const PARTNER_API_VERSION = "2027-01";
const PARTNER_HOST = "partners.shopify.com";
const TIMEOUT_MS = 5000;
const RETRY_DELAYS_MS = [200, 1000];
/** The codes of a refused query that Shopify can accept later. */
const TRANSIENT_CODES = [
  "THROTTLED",
  "INTERNAL_SERVER_ERROR",
  "TIMEOUT",
  // Too many bulk operations at the same time.
  "LIMIT_REACHED",
  "OPERATION_IN_PROGRESS",
];

/** Shopify did not answer, or gave an answer that we cannot use. The message contains no data. */
export class ShopifyError extends Error {
  override name = "ShopifyError";
  /** The HTTP status. Absent when there was no complete answer. */
  readonly status: number | undefined;
  /** The error code of a refused token, such as "invalid_grant". */
  readonly reason: string | undefined;
  /** The error codes of a refused query, such as "THROTTLED". Its HTTP status is 200. */
  readonly codes: readonly string[];

  constructor(message: string, status?: number, reason?: string, codes: readonly string[] = []) {
    super(message);
    this.status = status;
    this.reason = reason;
    this.codes = codes;
  }

  /** The app sent too many queries. */
  get isThrottled(): boolean {
    return this.status === 429 || this.codes.includes("THROTTLED");
  }

  get isTransient(): boolean {
    if (this.codes.length > 0) return this.codes.every((code) => TRANSIENT_CODES.includes(code));
    return this.status === undefined || this.status === 429 || this.status >= 500;
  }

  /** Shopify gave an answer, and it is no. */
  get isRefusal(): boolean {
    return !this.isTransient && this.status !== undefined && this.status >= 400;
  }
}

/** Sends a query to the Admin API of one shop. */
export type Graphql = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

/** The app is not installed, or Shopify refused its tokens. The merchant must open the app. */
export class NoAccessError extends Error {
  override name = "NoAccessError";
}

/** The message of an error of `fetch` can contain the address. */
export const networkErrorKind = (error: unknown): string => {
  const { name, cause } = error as Error & { cause?: { code?: string } };
  return cause?.code ?? name;
};

/** The tokens of one installation, as Shopify gives them for an ID token or a refresh token. */
export interface Grant {
  accessToken: string;
  refreshToken: string;
  expiresInMs: number;
  scopes: string[];
}

/** PostgreSQL does not accept a zero byte, or one half of a surrogate pair. JSON escapes both. */
const NEEDS_REPAIR = /\\u(0000|d[89a-f])/i;
const repair = (_key: string, value: unknown) =>
  typeof value === "string" ? value.replaceAll("\0", "").toWellFormed() : value;

/** Also removes the characters that the database does not accept. */
export const parseJson = (text: string) =>
  NEEDS_REPAIR.test(text) ? JSON.parse(text, repair) : JSON.parse(text);

async function post(
  host: ShopDomain | typeof PARTNER_HOST,
  path: string,
  body: string | URLSearchParams,
  headers: Record<string, string> = {},
  signal = AbortSignal.timeout(TIMEOUT_MS),
): Promise<{ status: number; body: unknown }> {
  try {
    const response = await fetch(`https://${host}${path}`, {
      method: "POST",
      headers: { accept: "application/json", ...headers },
      body,
      // A redirect must not take a token or a secret to a different server.
      redirect: "manual",
      signal,
    });
    const text = await response.text();
    // A failure can come without JSON, but its status is still an answer.
    return { status: response.status, body: response.ok ? parseJson(text) : parseObject(text) };
  } catch (error) {
    throw new ShopifyError(`Shopify did not answer: ${networkErrorKind(error)}`);
  }
}

async function requestToken(
  shop: ShopDomain,
  { clientId, secret }: AppRegistration,
  parameters: Record<string, string>,
): Promise<Record<string, unknown>> {
  const { status, body } = await post(
    shop,
    "/admin/oauth/access_token",
    new URLSearchParams({ client_id: clientId, client_secret: secret, ...parameters }),
  );
  const answer = (body ?? {}) as Record<string, unknown>;
  if (status !== 200) {
    const { error } = answer;
    const reason = /^\w{1,50}$/.exec(typeof error === "string" ? error : "")?.[0];
    const message = `Shopify refused a token with ${status}: ${reason ?? "no reason"}`;
    throw new ShopifyError(message, status, reason);
  }
  return answer;
}

async function requestGrant(
  shop: ShopDomain,
  app: AppRegistration,
  parameters: Record<string, string>,
): Promise<Grant> {
  const answer = await requestToken(shop, app, parameters);
  const { access_token, refresh_token, expires_in, scope } = answer;
  if (
    typeof access_token !== "string" ||
    typeof refresh_token !== "string" ||
    typeof expires_in !== "number" ||
    typeof scope !== "string"
  ) {
    throw new ShopifyError("Shopify gave a token without a necessary field", 200);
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

/** Gives an InvalidIdTokenError when a new ID token can help. */
async function exchange<T>(
  idToken: string,
  type: "offline" | "online",
  request: (parameters: Record<string, string>) => Promise<T>,
): Promise<T> {
  try {
    return await withRetries(() =>
      request({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: idToken,
        subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
        requested_token_type: `urn:shopify:params:oauth:token-type:${type}-access-token`,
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

export const exchangeIdToken = (
  shop: ShopDomain,
  app: AppRegistration,
  idToken: string,
): Promise<Grant> =>
  exchange(idToken, "offline", (parameters) =>
    requestGrant(shop, app, { ...parameters, expiring: "1" }),
  );

/**
 * Tells who the user of the ID token is. Only the answer with an online access token has this data.
 * We have no use for the token, so it goes nowhere.
 */
export async function readUser(
  shop: ShopDomain,
  app: AppRegistration,
  idToken: string,
  userId: string,
): Promise<NewPerson> {
  const { associated_user } = await exchange(idToken, "online", (parameters) =>
    requestToken(shop, app, parameters),
  );
  const user = (associated_user ?? {}) as Record<string, unknown>;
  if (String(user.id) !== userId) {
    throw new ShopifyError("Shopify did not tell who the user is", 200);
  }
  const name = [user.first_name, user.last_name].filter((part) => typeof part === "string");
  return {
    name: name.join(" ").trim() || "Staff member",
    email: user.email_verified === true && typeof user.email === "string" ? user.email : undefined,
    ownsAccount: user.account_owner === true,
  };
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

/** Shopify also refuses a query with the HTTP status 200. */
export const refusedQuery = (codes: readonly string[]) =>
  new ShopifyError(`Shopify refused a query: ${codes.join(", ")}`, 200, undefined, codes);

async function askGraphql<T>(
  host: ShopDomain | typeof PARTNER_HOST,
  path: string,
  accessToken: string,
  query: string,
  variables: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const { status, body } = await post(
    host,
    path,
    JSON.stringify({ query, variables }),
    { "content-type": "application/json", "x-shopify-access-token": accessToken },
    signal,
  );
  if (status !== 200) throw new ShopifyError(`Shopify refused a query with ${status}`, status);
  const { data, errors } = body as { data?: T; errors?: { extensions?: { code?: string } }[] };
  if (errors || !data) {
    // The text of an error can contain the data of the query, but its code cannot.
    const codes = errors?.map((error) => error.extensions?.code ?? "no code") ?? ["no data"];
    throw refusedQuery(codes);
  }
  return data;
}

export const requestGraphql = <T>(
  shop: ShopDomain,
  accessToken: string,
  query: string,
  variables?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> =>
  askGraphql(shop, `/admin/api/${API_VERSION}/graphql.json`, accessToken, query, variables, signal);

/** The token gives access to the full organization, so it is as secret as the secrets of the apps. */
export interface PartnerAccess {
  /** The number of the organization. */
  id: string;
  token: string;
}

/** Gives the `data` of an answer of the Partner API, which has no known shape yet. */
export const requestPartnerGraphql = (
  { id, token }: PartnerAccess,
  query: string,
  variables: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> =>
  askGraphql(
    PARTNER_HOST,
    `/${id}/api/${PARTNER_API_VERSION}/graphql.json`,
    token,
    query,
    variables,
    signal,
  );
