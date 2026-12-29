import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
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

it("knows that no email went away when the mail server refuses its text", async () => {
  const server = createServer(async (socket) => {
    const say = (line: string) => socket.write(`${line}\r\n`);
    say("220 mail.example.com");
    let isText = false;
    for await (const line of createInterface(socket)) {
      if (isText && line !== ".") continue;
      if (isText) say("454 Too many emails");
      else say(line === "DATA" ? "354 Send the text" : "250 OK");
      isText = line === "DATA";
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const send = createEmailSender(`smtp://127.0.0.1:${port}`, "primrow@example.com");
  const error = await send({ to: "a@example.com", subject: "Test", text: "Test" }).catch(
    (error) => error,
  );
  server.close();
  expect(error.message).toContain("454 Too many emails");
  expect(isNotSent(error)).toBe(true);
});
