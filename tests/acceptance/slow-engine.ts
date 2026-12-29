import { once } from "node:events";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

/** The engine needs this time for each search with the word "slow". */
export const SLOW_MS = 200;

/** An engine that is slow for some searches, and that knows how many of them run now. */
export interface SlowEngine {
  url: string;
  running: number;
  /** The largest number that ran at the same time. */
  most: number;
  /** The engine answers the slow searches only after the end of this promise. */
  held: Promise<void> | undefined;
  close(): Promise<void>;
}

export async function startSlowEngine(engineUrl: string): Promise<SlowEngine> {
  const state: Pick<SlowEngine, "running" | "most" | "held"> = {
    running: 0,
    most: 0,
    held: undefined,
  };
  const proxy: Server = createServer(async (incoming, answer) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const isSlow = incoming.url?.includes("_search") && body.includes("slow");
    if (isSlow) {
      state.most = Math.max(state.most, ++state.running);
      await sleep(SLOW_MS);
      await state.held;
      state.running--;
    }
    const { method, headers } = incoming;
    request(new URL(incoming.url ?? "/", engineUrl), { method, headers }, (result) => {
      answer.writeHead(result.statusCode ?? 500, result.headers);
      result.pipe(answer);
    })
      .on("error", () => answer.destroy())
      .end(body);
  }).listen(0, "127.0.0.1");
  await once(proxy, "listening");
  return Object.assign(state, {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    async close() {
      proxy.closeAllConnections();
      proxy.close();
      await once(proxy, "close");
    },
  });
}
