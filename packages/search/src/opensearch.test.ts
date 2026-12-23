import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createOpenSearchEngine } from "./opensearch.ts";

let server: Server | undefined;

async function engineWithResponse(status: number, body: unknown) {
  server = createServer((_request, response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return createOpenSearchEngine({ url: `http://127.0.0.1:${port}` });
}

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

describe("ping", () => {
  // One index without a place makes the cluster red, and all other stores operate.
  it.each(["green", "yellow", "red"])("resolves when the cluster is %s", async (status) => {
    const engine = await engineWithResponse(200, { status, number_of_data_nodes: 1 });
    await expect(engine.ping()).resolves.toBeUndefined();
  });

  it("rejects when no node with data is in the cluster", async () => {
    const engine = await engineWithResponse(200, { status: "red", number_of_data_nodes: 0 });
    await expect(engine.ping()).rejects.toThrow("no data node");
  });

  it("rejects when the engine returns an error", async () => {
    const engine = await engineWithResponse(503, { error: "unavailable" });
    await expect(engine.ping()).rejects.toThrow();
  });
});
