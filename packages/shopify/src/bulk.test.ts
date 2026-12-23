import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { ShopifyError } from "./api.ts";
import { download, type Group, readGroups } from "./bulk.ts";

const line = (value: object) => `${JSON.stringify(value)}\n`;
const FIRST = line({ id: "1", title: "Größe 👕" }) + line({ id: "1a", __parentId: "1" });
const SECOND = line({ id: "2", title: "B" }) + line({ id: "2a", __parentId: "2" });
const FILE = Buffer.from(FIRST + SECOND);
const START_OF_SECOND = Buffer.byteLength(FIRST);

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function serve(listener: RequestListener) {
  const server = createServer(listener).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/file?signature=secret`;
}

const running = new AbortController().signal;

async function collect<T>(items: AsyncIterable<T>) {
  const all: T[] = [];
  for await (const item of items) all.push(item);
  return all;
}

async function* chunksOf(size: number, file: Buffer) {
  for (let i = 0; i < file.length; i += size) yield file.subarray(i, i + size);
}

const describeGroups = (groups: Group[]) =>
  groups.map(({ root, children, end }) => [root.title, children.map(({ id }) => id), end]);

it("reads a file in pieces of each size, also inside a character", async () => {
  for (const file of [FILE, FILE.subarray(0, -1)]) {
    for (const size of [1, 2, 3, 7, 1000]) {
      expect(describeGroups(await collect(readGroups(chunksOf(size, file), 0)))).toEqual([
        ["Größe 👕", ["1a"], START_OF_SECOND],
        ["B", ["2a"], file.length],
      ]);
    }
  }
});

it("gives no part of an item when the download breaks", async () => {
  async function* broken() {
    yield FILE.subarray(0, -5);
    throw new Error("broken");
  }
  const groups: Group[] = [];
  await expect(async () => {
    for await (const group of readGroups(broken(), 0)) groups.push(group);
  }).rejects.toThrow("broken");
  expect(describeGroups(groups)).toEqual([["Größe 👕", ["1a"], START_OF_SECOND]]);
});

it("refuses a line that belongs to a different item", async () => {
  const file = Buffer.from(FIRST + line({ id: "3a", __parentId: "3" }));
  await expect(collect(readGroups(chunksOf(100, file), 0))).rejects.toThrow("parent");
});

it("continues at a position, also when the server ignores the range", async () => {
  const withRange = await serve((request, response) => {
    expect(request.headers.range).toBe(`bytes=${START_OF_SECOND}-`);
    response.writeHead(206).end(FILE.subarray(START_OF_SECOND));
  });
  const withoutRange = await serve((_request, response) => {
    response.write(FILE.subarray(0, 3));
    setTimeout(() => response.end(FILE.subarray(3)), 20);
  });
  for (const url of [withRange, withoutRange]) {
    const chunks = await collect(download(url, START_OF_SECOND, running));
    expect(Buffer.concat(chunks).toString()).toBe(SECOND);
  }
});

it("stops a silent download, and keeps the URL out of the error", async () => {
  const silent = await serve((_request, response) => response.write(FIRST));
  const closed = await serve((_request, response) => response.destroy());
  const busy = await serve((_request, response) => response.writeHead(503).end());
  const expired = await serve((_request, response) => response.writeHead(403).end());
  for (const url of [silent, closed, busy, expired]) {
    const error = await collect(download(url, 0, running, 50)).catch((error) => error);
    expect(error).toBeInstanceOf(ShopifyError);
    expect(error.isTransient, "a new try can help").toBe(url !== expired);
    expect(error.message).not.toContain("127.0.0.1");
  }
});
