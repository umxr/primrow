/** App Bridge. The server adds it only when the page opens in the Shopify admin. */
export interface AppBridge {
  idToken(): Promise<string>;
  scopes: { request(scopes: string[]): Promise<{ result: "granted-all" | "declined-all" }> };
}

/** Sends a request about the selected store. */
export type CallServer = <T>(method: string, path: string, data?: object) => Promise<T>;

/** The server refused a request, or a different program answered. */
export class ServerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** The page itself did not start the work, so nothing changed. */
export class PageRefusal extends Error {}

/** A different person saved a newer version. */
export const isStale = (error: unknown) => error instanceof ServerError && error.status === 409;
/** The server refuses a large request before it reads it, so it cannot tell what is too large. */
export const isTooLarge = (error: unknown) => error instanceof ServerError && error.status === 413;

/** The server also names the place in the request, such as "redirects.1.url: ". */
export const withoutPlace = (text: string) =>
  text.replace(/^(rules|synonyms|redirects|filters)[^\s:]*: /, "");

/**
 * After a save that failed, the page shows the draft of the server again, without the last changes. The
 * server tells only the reason when it refuses the content. A save without an answer can also be done.
 */
export function textOfFailedSave(error: unknown): string {
  if (isTooLarge(error)) {
    return "Your change is not saved, because the draft is then too large. All rules, synonyms and redirects together can have 1 MB, and the filters 200 kB.";
  }
  const text = withoutPlace((error as Error).message);
  // An answer that the page cannot read has the status of a success.
  const isServerRefusal =
    error instanceof ServerError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 429;
  const isRefusal = isServerRefusal || error instanceof PageRefusal;
  return isRefusal
    ? text
    : `${text.replace(/\.$/, "")}. Your last changes can be lost. Look at the page, and make them again if they are not there.`;
}

/**
 * A slow database, or a proxy that does not reach the server, for example during a restart. Some
 * addresses give 500 for a slow database. Only 501 stays the same: the server has no such function.
 */
const isUnavailable = (status: number) => status >= 500 && status !== 501;
const READ_AGAIN_MS = 1000;

/**
 * Reads one more time after a failure, because most of them are short and the page would stay without
 * this part. It sends a change only one time, because the server can have it already.
 */
async function ask(path: string, init?: RequestInit): Promise<Response> {
  const isRead = (init?.method ?? "GET") === "GET";
  const send = () => fetch(path, init).catch(() => undefined);
  let response = await send();
  if (isRead && (!response || isUnavailable(response.status))) {
    await new Promise((resolve) => setTimeout(resolve, READ_AGAIN_MS));
    response = await send();
  }
  // The browser gives only a technical text when there is no connection.
  if (!response) throw new Error("The server does not answer. Try again later.");
  return response;
}

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  // A different program, such as a proxy, can answer in place of the server.
  const body = await response.json().catch(() => undefined);
  if (!response.ok || body === undefined) {
    throw new ServerError(body?.error ?? "The server gave no answer.", response.status);
  }
  return body as T;
}

const request = (method: string, data?: object, headers?: Record<string, string>): RequestInit => ({
  method,
  headers: { ...headers, ...(data && { "content-type": "application/json" }) },
  ...(data && { body: JSON.stringify(data) }),
});

export const callFromShopify =
  (shopify: AppBridge): CallServer =>
  async (method, path, data) => {
    const send = async () => {
      const authorization = `Bearer ${await shopify.idToken()}`;
      return ask(path, request(method, data, { authorization }));
    };
    let response = await send();
    // App Bridge can give an ID token that expires on the way to the server.
    if (response.status === 401) response = await send();
    return read(response);
  };

/** The browser adds the cookie of the session. */
export const callFromSession =
  (storeId: string, onNoAccess: () => void): CallServer =>
  async (method, path, data) => {
    const response = await ask(path, request(method, data, { "primrow-store": storeId }));
    if (response.status === 401) onNoAccess();
    return read(response);
  };

export interface Session {
  email: string;
  stores: { id: string; name: string }[];
}

const SESSION = "/auth/session";

/** Gives "off" when the server has no sign-in outside of Shopify. */
export async function readSession(): Promise<Session | "none" | "off"> {
  const response = await ask(SESSION);
  if (response.status === 404) return "off";
  return response.status === 401 ? "none" : read<Session>(response);
}

export const readMethods = async () => read<{ google: boolean }>(await ask("/auth/methods"));
export const startSession = async (token: string) =>
  read<Session>(await ask(SESSION, request("POST", { token })));
export const endSession = async () => read<void>(await ask(SESSION, request("DELETE")));
export const askForLink = async (email: string) =>
  read<{ minutes: number }>(await ask("/auth/link", request("POST", { email })));
