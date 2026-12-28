import { setTimeout as sleep } from "node:timers/promises";
import { expect } from "vitest";
import type { PrimrowServer } from "./primrow-server.ts";
import type { FalseShop, FalseShopify } from "./shopify-server.ts";
import { gid, type TestStore } from "./shopify-store.ts";

export type Parameters = Record<string, string | string[]>;
export type Results = {
  products: { id: string }[];
  total: number;
  /** The products have only some of the words. */
  partial?: true;
  filters?: { filter: string; values?: { value: string; count: number }[] }[];
};

/** A store with the app, and its two API keys. */
export interface Shop {
  domain: string;
  /** The store on the false Shopify. */
  source: FalseShop;
  publicKey: string;
  secretKey: string;
  /** Searches as a shopper. With a key, it searches as the server of the merchant. */
  search(path: string, parameters?: Parameters, key?: string): Promise<Response>;
  /** Gives the body of a correct answer. */
  get(path: string, parameters?: Parameters, key?: string): Promise<Results>;
  /** Sends a request with the secret key. */
  send(method: string, path: string, body?: unknown, key?: string): Promise<Response>;
}

let requests = 0;

/** One key has a limit of requests, and the tests are faster. They wait as a correct client does. */
async function patiently(send: () => Promise<Response>): Promise<Response> {
  for (;;) {
    const response = await send();
    if (response.status !== 429) return response;
    await sleep(Number(response.headers.get("retry-after")) * 1000);
  }
}

/** The server must have `TRUSTED_PROXIES: "1"`. */
export async function installShop(
  server: PrimrowServer,
  shopify: FalseShopify,
  domain: string,
  store: TestStore,
): Promise<Shop> {
  const source = shopify.addShop(domain, store);
  const { status } = await server.openApp(domain);
  // Only the log tells why the server refused.
  expect(status, server.log.slice(-2000)).toBe(200);
  const makeKey = async (type: string) => {
    const body = JSON.stringify({ type, name: "Test" });
    const made = await server.asMerchant(domain, "/v1/keys", { method: "POST", body });
    return ((await made.json()) as { key: string }).key;
  };
  const [publicKey, secretKey] = [await makeKey("public"), await makeKey("secret")];

  const search: Shop["search"] = (path, parameters = {}, key = publicKey) => {
    const all = Object.entries({ market: gid("Market", 1), locale: "en", ...parameters });
    const pairs = all.flatMap(([name, values]) => [values].flat().map((value) => [name, value]));
    // Each request comes from a different shopper, because one shopper has a limit.
    const address = `10.0.${Math.floor(++requests / 250) % 250}.${requests % 250}`;
    return patiently(() =>
      fetch(`${server.url}/v1/${path}?${new URLSearchParams(pairs)}`, {
        headers: { "x-forwarded-for": address, authorization: `Bearer ${key}` },
      }),
    );
  };
  return {
    domain,
    source,
    publicKey,
    secretKey,
    search,
    async get(path, parameters, key) {
      const response = await search(path, parameters, key);
      const answer = await response.text();
      expect(response.status, `${JSON.stringify(parameters)} ${answer}`).toBe(200);
      return JSON.parse(answer) as Results;
    },
    send: (method, path, body, key = secretKey) =>
      patiently(() =>
        fetch(`${server.url}/v1/${path}`, {
          method,
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        }),
      ),
  };
}
