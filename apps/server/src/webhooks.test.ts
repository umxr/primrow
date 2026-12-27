import { execFileSync } from "node:child_process";
import { pbkdf2 } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import {
  type AddressInfo,
  connect,
  createServer,
  type NetConnectOpts,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import type { Outcome, WebhookMessage, Webhooks } from "@primrow/core";
import { afterEach, expect, it, vi } from "vitest";
import { runWebhooks } from "./webhooks.ts";

vi.mock("node:net", async (original) => {
  const net = await original<typeof import("node:net")>();
  return { ...net, connect: vi.fn(net.connect) };
});

const WAIT = { timeout: 5000, interval: 20 };
const stopping: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const stop of stopping.splice(0).reverse()) await stop();
});

/** A receiver that can write bytes that are not a usual answer. */
async function startReceiver(onRequest: (socket: Socket, head: string) => void) {
  const sockets = new Set<Socket>();
  let connections = 0;
  const receiver: Server = createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.on("error", () => {}).on("close", () => sockets.delete(socket));
    socket.once("data", (data) => onRequest(socket, String(data)));
  }).listen(0, "127.0.0.1");
  await once(receiver, "listening");
  stopping.push(async () => {
    for (const socket of sockets) socket.destroy();
    receiver.close();
    await once(receiver, "close");
  });
  return {
    sockets,
    connections: () => connections,
    port: (receiver.address() as AddressInfo).port,
  };
}

/** Sends one message to each address, and gives the outcomes by address. */
function deliver(urls: string[], { toPrivate = true, finish = async () => {} } = {}) {
  const waiting = urls.map(
    (url, index): WebhookMessage => ({
      webhookId: String(index),
      id: String(index),
      url,
      body: "{}",
      sign: () => ({}),
    }),
  );
  const outcomes = new Map<string, Outcome>();
  const log = vi.fn();
  const webhooks: Pick<Webhooks, "take" | "finish"> = {
    take: async (limit) => waiting.splice(0, limit),
    async finish({ url }, outcome) {
      outcomes.set(url, outcome);
      await finish();
    },
  };
  const stop = new AbortController();
  const run = runWebhooks({ webhooks, toPrivate, signal: stop.signal, log });
  stopping.push(() => {
    stop.abort();
    return run;
  });
  return { outcomes, log, waiting };
}

it("does not connect to a private address that is in the database", async () => {
  // The owner of the server can remove the permission for these addresses later.
  const receiver = await startReceiver(() => {});
  const url = `https://127.0.0.1:${receiver.port}/`;
  const { outcomes } = deliver([url], { toPrivate: false });
  await vi.waitFor(() => expect(outcomes.size).toBe(1), WAIT);
  expect(outcomes.get(url)).toEqual({ error: "The address is not public" });
  expect(receiver.connections()).toBe(0);
});

it("does not tell if a name has a private address or no address", async () => {
  const urls = ["https://localhost/", "https://no-such-name.invalid/"];
  const { outcomes } = deliver(urls, { toPrivate: false });
  await vi.waitFor(() => expect(outcomes.size).toBe(2), WAIT);
  expect(outcomes.get(urls[0] ?? "")).toEqual(outcomes.get(urls[1] ?? ""));
});

it("stops a receiver that sends temporary answers without an end", async () => {
  let isOpen = true;
  const endless = await startReceiver((socket) => {
    socket.on("close", () => {
      isOpen = false;
    });
    const write = () => {
      if (isOpen)
        socket.write("HTTP/1.1 100 Continue\r\n\r\n".repeat(50), () => setImmediate(write));
    };
    write();
  });
  const usual = await startReceiver((socket) => {
    socket.write("HTTP/1.1 103 Early Hints\r\n\r\nHTTP/1.1 100 Continue\r\n\r\n");
    socket.end("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
  });
  const urls = [endless, usual].map(({ port }) => `http://127.0.0.1:${port}/`);
  const { outcomes } = deliver(urls);
  await vi.waitFor(() => expect(outcomes.size).toBe(2), WAIT);
  expect(outcomes.get(urls[0] ?? "")).toEqual({ error: "No last status in the answer" });
  expect(outcomes.get(urls[1] ?? "")).toEqual({ status: 200 });
  await vi.waitFor(() => expect(isOpen).toBe(false), WAIT);
});

it("closes the connection after a strange or a very large answer", async () => {
  const change = await startReceiver((socket) =>
    socket.write("HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: x\r\n\r\n"),
  );
  const large = await startReceiver((socket) => {
    socket.write("HTTP/1.1 200 OK\r\ncontent-length: 900000000\r\n\r\n");
  });
  const urls = [change, large].map(({ port }) => `http://127.0.0.1:${port}/`);
  const { outcomes } = deliver(urls);
  await vi.waitFor(() => expect(outcomes.size).toBe(2), WAIT);
  expect(outcomes.get(urls[0] ?? "")).toEqual({ error: "No answer" });
  expect(outcomes.get(urls[1] ?? "")).toEqual({ status: 200 });
  await vi.waitFor(() => expect(change.sockets.size + large.sockets.size).toBe(0), WAIT);
});

it("continues when the database does not accept the result", async () => {
  const receiver = await startReceiver((socket) =>
    socket.end("HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n"),
  );
  const url = `http://127.0.0.1:${receiver.port}/`;
  const finish = () => Promise.reject(Object.assign(new Error("A secret"), { code: "57P01" }));
  const { outcomes, log, waiting } = deliver([`${url}1`], { finish });
  await vi.waitFor(() => expect(log).toHaveBeenCalled(), WAIT);
  expect(log.mock.calls).toEqual([["The webhooks have no database: 57P01"]]);
  waiting.push({ webhookId: "2", id: "2", url: `${url}2`, body: "{}", sign: () => ({}) });
  await vi.waitFor(() => expect(outcomes.size).toBe(2), WAIT);
});

it("sends a message while 60 other receivers give no answer", async () => {
  const silent = await startReceiver(() => {});
  const good = await startReceiver((socket) =>
    socket.end("HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n"),
  );
  const last = `http://127.0.0.1:${good.port}/`;
  const { outcomes } = deliver([
    ...Array.from({ length: 60 }, (_, index) => `http://127.0.0.1:${silent.port}/${index}`),
    last,
  ]);
  await vi.waitFor(() => expect(outcomes.get(last)).toEqual({ status: 204 }), WAIT);
});

it("stops a receiver that sends empty lines without an end", async () => {
  let isOpen = true;
  const { port } = await startReceiver((socket) => {
    socket.setNoDelay().on("close", () => {
      isOpen = false;
    });
    const write = () => {
      if (isOpen) socket.write("\n", () => setImmediate(write));
    };
    write();
  });
  const url = `http://127.0.0.1:${port}/`;
  const { outcomes } = deliver([url]);
  await vi.waitFor(() => expect(outcomes.size).toBe(1), WAIT);
  expect(outcomes.get(url)).toEqual({ error: "No last status in the answer" });
  await vi.waitFor(() => expect(isOpen).toBe(false), WAIT);
});

it("names the receiver as the address does, and gives no port when the address has none", async () => {
  const heads: string[] = [];
  const receiver = await startReceiver((socket, head) => {
    heads.push(/^host: (.*)\r$/im.exec(head)?.[1] ?? "");
    socket.end("HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n");
  });
  // A test cannot always listen at port 80, so these connections go to the port of the receiver.
  const net = await vi.importActual<typeof import("node:net")>("node:net");
  const ports: unknown[] = [];
  vi.mocked(connect).mockImplementation(((options: NetConnectOpts) => {
    ports.push("port" in options && options.port);
    return net.connect({ ...options, port: receiver.port });
  }) as typeof connect);
  stopping.push(async () => void vi.mocked(connect).mockImplementation(net.connect));
  for (const url of ["http://127.0.0.1/", "http://localhost:80/", "http://127.0.0.1:8080/"]) {
    const { outcomes } = deliver([url]);
    await vi.waitFor(() => expect(outcomes.get(url)).toEqual({ status: 204 }), WAIT);
  }
  expect(ports).toEqual([80, 80, 8080]);
  expect(heads).toEqual(["127.0.0.1", "localhost", "127.0.0.1:8080"]);
});

it("sends only to a receiver whose certificate is for the address", async () => {
  const folder = mkdtempSync(join(tmpdir(), "primrow-webhooks-"));
  const [keyFile, certFile] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  const usual = getCACertificates("default");
  stopping.push(async () => {
    setDefaultCACertificates(usual);
    rmSync(folder, { recursive: true });
  });
  const options = "req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=test".split(" ");
  const files = ["-addext", "subjectAltName=IP:127.0.0.1", "-keyout", keyFile, "-out", certFile];
  execFileSync("openssl", [...options, ...files], { stdio: "ignore" });
  const cert = readFileSync(certFile, "utf8");
  setDefaultCACertificates([...usual, cert]);
  const names: string[] = [];
  const hosts: unknown[] = [];
  const SNICallback = (name: string, callback: (error: null) => void) => {
    names.push(name);
    callback(null);
  };
  const key = readFileSync(keyFile);
  const receiver = createHttpsServer({ key, cert, SNICallback }, (request, response) => {
    hosts.push(request.headers.host);
    request.resume();
    response.end("x".repeat(5_000_000));
  }).listen(0, "127.0.0.1");
  await once(receiver, "listening");
  stopping.push(async () => receiver.close());
  const { port } = receiver.address() as AddressInfo;
  const urls = [`https://127.0.0.1:${port}/`, `https://localhost:${port}/`];
  const { outcomes } = deliver(urls);
  await vi.waitFor(() => expect(outcomes.size).toBe(2), WAIT);
  expect(outcomes.get(urls[0] ?? "")).toEqual({ status: 200 });
  expect(outcomes.get(urls[1] ?? "")).toEqual({
    error: "No connection (ERR_TLS_CERT_ALTNAME_INVALID)",
  });
  expect(names).toEqual(["localhost"]);
  expect(hosts).toEqual([`127.0.0.1:${port}`]);
});

it("stops a receiver that sends one TLS record in small parts", async () => {
  // Node shows nothing of a record before its end, and here it is the first one of 16 KB.
  const { port, sockets } = await startReceiver((socket) => {
    socket.setNoDelay().write(Buffer.from([22, 3, 3, 0x40, 0, 2, 0, 0x3f, 0xfc]));
    const write = () => {
      if (!socket.destroyed) socket.write("\0", () => setImmediate(write));
    };
    write();
  });
  const url = `https://127.0.0.1:${port}/`;
  const { outcomes } = deliver([url]);
  await vi.waitFor(() => expect(outcomes.size).toBe(1), WAIT);
  expect(outcomes.get(url)).toEqual({ error: "No last status in the answer" });
  await vi.waitFor(() => expect(sockets.size).toBe(0), WAIT);
});

it("stops a receiver that sends many bytes without a status", async () => {
  const { port, sockets } = await startReceiver((socket) =>
    socket.write("HTTP/1.1 100 Continue\r\n\r\n".repeat(20_000)),
  );
  const url = `http://127.0.0.1:${port}/`;
  const { outcomes } = deliver([url]);
  await vi.waitFor(() => expect(outcomes.size).toBe(1), WAIT);
  expect(outcomes.get(url)).toEqual({ error: "No last status in the answer" });
  await vi.waitFor(() => expect(sockets.size).toBe(0), WAIT);
});

it("does not wait for the IPv6 address when the name server gives only the IPv4 address", async () => {
  let stop = () => {};
  vi.spyOn(Resolver.prototype, "resolve4").mockResolvedValue(["127.0.0.1"]);
  vi.spyOn(Resolver.prototype, "resolve6").mockReturnValue(
    new Promise((_, reject) => {
      stop = () => reject(new Error("ECANCELLED"));
    }),
  );
  vi.spyOn(Resolver.prototype, "cancel").mockImplementation(() => stop());
  const { outcomes } = deliver(["https://example.com/"], { toPrivate: false });
  await vi.waitFor(() => expect(outcomes.size).toBe(1), WAIT);
  expect([...outcomes.values()]).toEqual([{ error: "The address is not public" }]);
});

it("finds an address without the threads that the database and the engine need", async () => {
  // Node has 4 of these threads. A name server without an answer keeps one for many seconds.
  let working = 8;
  const work = Array.from(
    { length: working },
    () =>
      new Promise<void>((resolve) =>
        pbkdf2("a", "b", 3_000_000, 64, "sha512", () => {
          working--;
          resolve();
        }),
      ),
  );
  const { outcomes } = deliver(["https://localhost/"], { toPrivate: false });
  await vi.waitFor(() => expect(outcomes.size).toBe(1), WAIT);
  expect(working).toBe(8);
  await Promise.all(work);
}, 30_000);
