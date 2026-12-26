import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { expect, it } from "vitest";
import { createEmailSender, isNotSent } from "./email.ts";

it("knows that no email went away when no server listens", async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  const send = createEmailSender(`smtp://127.0.0.1:${port}`, "primrow@example.com");
  const error = await send({ to: "a@example.com", subject: "Test", text: "Test" }).catch(
    (error) => error,
  );
  expect(error).toBeInstanceOf(Error);
  expect(isNotSent(error)).toBe(true);
  expect(isNotSent({ code: "ETIMEDOUT" })).toBe(false);
});
