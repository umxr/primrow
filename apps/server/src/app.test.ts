import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";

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

it("GET /openapi.json describes each route", async () => {
  const response = await createApp({ checks: {} }).request("/openapi.json");
  const document = (await response.json()) as { paths: Record<string, unknown> };
  expect(Object.keys(document.paths)).toEqual(["/healthz", "/readyz"]);
});
