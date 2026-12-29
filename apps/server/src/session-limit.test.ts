import { Hono } from "hono";
import { expect, it } from "vitest";
import { createSessionLimit } from "./session-limit.ts";

it("takes nothing for the correct sessions that it does not know yet", async () => {
  const sessions = createSessionLimit(0);
  const app = new Hono();
  app.get("/:session", async (c) => {
    const session = c.req.param("session");
    const read = async () => (session.startsWith("correct") ? "found" : undefined);
    return (await sessions.use(c, session, read)) ? c.body(null, 200) : c.body(null, 401);
  });
  // As the server for Node gives it.
  const env = { incoming: { socket: { remoteAddress: "192.0.2.1" } } };
  const count = async (name: string, status: number) => {
    let found = 0;
    for (let id = 0; id < 300; id++) {
      if ((await app.request(`/${name}${id}`, {}, env)).status === status) found++;
    }
    return found;
  };
  // As after a restart, for an office with one address.
  expect(await count("correct", 200)).toBe(300);
  expect(await count("wrong", 429)).toBeGreaterThan(100);
  expect(await count("correct", 200), "known ones").toBe(300);
});
