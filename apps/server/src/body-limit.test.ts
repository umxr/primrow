import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, it } from "vitest";
import { limitBody } from "./body-limit.ts";

let server: ReturnType<typeof serve>;
let url: string;
beforeAll(async () => {
  const app = new Hono();
  app.post("/", limitBody(200_000), async (c) => c.text(`${(await c.req.text()).length}`));
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve());
  });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const post = (body: RequestInit["body"]) =>
  fetch(url, { method: "POST", body: body ?? null, duplex: "half" } as RequestInit);

it("refuses a body that is too large, and the next request on the connection operates", async () => {
  for (const size of [200_001, 300_000, 3_000_000]) {
    const refused = await post("x".repeat(size));
    expect(refused.status, `${size}`).toBe(413);
    expect(await refused.json()).toEqual({ error: "The request is too large" });
    const next = await post("x".repeat(200_000));
    expect(await next.text(), `after ${size}`).toBe("200000");
  }
});

it("refuses a large body without a length", async () => {
  const stream = new Blob(["x".repeat(300_000)]).stream();
  expect((await post(stream)).status).toBe(413);
});
