import { createHmac } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StoreId } from "@primrow/core";
import { createShopify, ShopifyError } from "@primrow/shopify";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import type { HasIndex } from "./shopify.ts";

const up = async () => {};
const down = async () => {
  throw new Error("connection refused at 10.0.0.1");
};

describe("GET /readyz", () => {
  it("returns 200 when all dependencies are available", async () => {
    const response = await createApp({ checks: { database: up, search: up } }).request("/readyz");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ready: true,
      dependencies: { database: "up", search: "up" },
    });
  });

  it("returns 503, names the failed dependency and hides the error text", async () => {
    const onCheckError = vi.fn();
    const app = createApp({ checks: { database: up, search: down }, onCheckError });
    const response = await app.request("/readyz");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      ready: false,
      dependencies: { database: "up", search: "down" },
    });
    expect(onCheckError).toHaveBeenCalledWith("search", expect.any(Error));
  });

  it("reports a dependency that does not answer", async () => {
    const app = createApp({ checks: { search: () => new Promise(() => {}) }, checkTimeoutMs: 10 });
    expect((await app.request("/readyz")).status).toBe(503);
  });
});

it("GET /healthz does not use the dependencies", async () => {
  expect((await createApp({ checks: { database: down } }).request("/healthz")).status).toBe(200);
});

it("tells the browser not to guess a type, and not to give our addresses to other sites", async () => {
  const app = createApp({ checks: {} });
  for (const path of ["/healthz", "/openapi.json", "/unknown"]) {
    const { headers } = await app.request(path);
    expect(headers.get("x-content-type-options"), path).toBe("nosniff");
    // With "no-referrer", the forms of our pages have no origin, and the server refuses them.
    expect(headers.get("referrer-policy"), path).toBe("strict-origin-when-cross-origin");
  }
});

it("GET /openapi.json describes each route", async () => {
  const response = await createApp({ checks: {} }).request("/openapi.json");
  const document = (await response.json()) as { paths: Record<string, unknown> };
  expect(Object.keys(document.paths)).toEqual(["/healthz", "/readyz"]);
});

it("makes the text of /openapi.json one time", async () => {
  const app = createApp({ checks: {} });
  const make = vi.spyOn(app, "getOpenAPI31Document");
  const read = async () => {
    const response = await app.request("/openapi.json");
    expect(response.headers.get("content-type")).toMatch("application/json");
    return response.text();
  };
  const first = await read();
  expect(await read()).toBe(first);
  expect(make).toHaveBeenCalledOnce();
});

describe("with Shopify", () => {
  const registration = { clientId: "client-id", secret: "app-secret" };
  // The pool never connects, because these requests stop before the database.
  const shopify = createShopify({
    pool: new Pool(),
    webhookPool: new Pool(),
    apps: [registration],
    encryptionKey: Buffer.alloc(32),
    log: () => {},
  });
  let adminDir: string;

  beforeAll(async () => {
    adminDir = await mkdtemp(join(tmpdir(), "primrow-"));
    const page = `<!doctype html><html><head><script type="module" src="/main.js"></script></head></html>`;
    await writeFile(join(adminDir, "index.html"), page);
    await writeFile(join(adminDir, "main.js"), "");
  });
  afterAll(() => rm(adminDir, { recursive: true }));

  function idToken(expiresInS = 60) {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: "https://example.myshopify.com/admin",
      dest: "https://example.myshopify.com",
      aud: registration.clientId,
      sub: "1",
      nbf: now - 100,
      exp: now + expiresInS,
    };
    const content = [{ alg: "HS256" }, claims]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");
    const signature = createHmac("sha256", registration.secret).update(content);
    return `${content}.${signature.digest("base64url")}`;
  }

  it("gives App Bridge and a frame to the Shopify admin, only with an ID token of Shopify", async () => {
    const app = createApp({ checks: {}, adminDir, shopify });
    // A reload of the frame sends an ID token that expired.
    for (const token of [idToken(), idToken(-60)]) {
      const embedded = await app.request(`/?shop=other.myshopify.com&id_token=${token}`);
      expect(embedded.headers.get("content-security-policy")).toBe(
        "frame-ancestors https://example.myshopify.com https://admin.shopify.com",
      );
      const page = await embedded.text();
      expect(page).toContain(`<meta name="shopify-api-key" content="client-id" />`);
      expect(page.match(/<script.*?>/)?.[0]).toBe(
        `<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js">`,
      );
    }

    const withoutShopify = createApp({ checks: {}, adminDir });
    for (const [server, path] of [
      [app, "/"],
      [app, "/index.html"],
      [app, `/?id_token=${idToken()}x`],
      [app, `/index.html?id_token=${idToken()}`],
      [withoutShopify, `/?id_token=${idToken()}`],
    ] as const) {
      const response = await server.request(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-security-policy"), path).toBe("frame-ancestors 'none'");
      expect(await response.text(), path).not.toContain("cdn.shopify.com");
    }
  });

  it("tells App Bridge to send a new ID token", async () => {
    const response = await createApp({ checks: {}, shopify }).request("/shopify/session", {
      method: "POST",
      headers: { authorization: `Bearer ${idToken(-60)}` },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("x-shopify-retry-invalid-session-request")).toBe("1");
  });

  type State = "running" | "done" | "failed";
  it.each<[string, State, State, HasIndex]>([
    ["the index is ready", "done", "done", async () => true],
    ["the index is not ready", "done", "running", async () => false],
    ["the engine refuses", "done", "done", () => Promise.reject(new Error("No connection"))],
    ["the engine does not answer", "done", "done", () => new Promise<never>(() => {})],
    ["the import runs", "running", "running", async () => true],
    ["the import failed", "failed", "failed", async () => false],
  ])("tells the state of the import when %s", async (_, state, expected, hasIndex) => {
    const count = { imported: 1, skipped: 0 };
    const storeId = "00000000-0000-4000-8000-000000000001" as StoreId;
    const readImport = async () => ({ storeId, state, products: count, collections: count });
    const app = createApp({
      ...{ checks: {}, checkTimeoutMs: 20, hasIndex },
      shopify: { ...shopify, readImport },
    });
    const response = await app.request("/shopify/import", {
      headers: { authorization: `Bearer ${idToken()}` },
    });
    expect(response.status).toBe(200);
    // The ID of the store is not for the page.
    expect(await response.json()).toEqual({
      ...{ state: expected, products: count, collections: count },
    });
  });

  it("refuses a webhook that is too large", async () => {
    const response = await createApp({ checks: {}, shopify }).request("/shopify/webhooks", {
      method: "POST",
      body: "x".repeat(1024 * 1024 + 1),
    });
    expect(response.status).toBe(413);
  });

  it("returns 502 when Shopify has a problem, so that Shopify sends the webhook again", async () => {
    const onError = vi.fn();
    const receiveWebhook = () => Promise.reject(new ShopifyError("Shopify did not answer"));
    const app = createApp({ checks: {}, shopify: { ...shopify, receiveWebhook }, onError });
    const response = await app.request("/shopify/webhooks", { method: "POST" });
    expect(response.status).toBe(502);
    expect(onError).toHaveBeenCalledWith(expect.any(ShopifyError));
  });
});
