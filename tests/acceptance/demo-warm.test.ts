// UMA-415: the first visitor after a release gets products, although a new search engine is slow.
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";

const WARM = fileURLToPath(new URL("../../apps/demo/warm.ts", import.meta.url));
const KEY = `pk_${"a".repeat(32)}`;

interface Answer {
  status?: number;
  total?: number;
  /** `Infinity` is a server that never answers. */
  delay?: number;
}
const FAST: Answer = {};
const isGood = ({ status = 200, total = 3, delay = 0 }: Answer) =>
  status === 200 && total > 0 && delay === 0;

let server: Server;
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

/** Runs the script with a false Primrow, and gives the answers in their sequence. */
async function warm(answerOf: (request: number) => Answer, environment = {}) {
  const requests: { url: URL; answer: Answer }[] = [];
  server = createServer((request, response) => {
    const answer = answerOf(requests.length);
    requests.push({ url: new URL(request.url ?? "", "http://primrow"), answer });
    const { status = 200, total = 3, delay = 0 } = answer;
    const products = Array.from({ length: total }, (_, id) => ({ id: `${id}` }));
    if (delay === Number.POSITIVE_INFINITY) return;
    setTimeout(() => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ total, products }));
    }, delay);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const start = performance.now();
  const { stdout } = await promisify(execFile)(process.execPath, [WARM, address], {
    env: { PATH: process.env.PATH, VITE_PRIMROW_KEY: KEY, ...environment },
    // The script must stop itself before this.
    timeout: 10_000,
  });
  return { requests, stdout, ms: performance.now() - start };
}

it("searches until the answers have products and are fast", async () => {
  const bad = [{ status: 503 }, { total: 0 }, { delay: 700 }];
  for (const answer of bad) {
    // One bad answer between good ones is sufficient to search again.
    const { requests, stdout } = await warm((request) => (request === 5 ? answer : FAST));
    const last = requests.findLastIndex((one) => !isGood(one.answer));
    expect(last).toBe(5);
    const after = requests.slice(last + 1).map(({ url }) => `${url.pathname} ${url.search}`);
    // The searches of the start page and the suggestions each had a good answer after that.
    for (const path of ["/v1/search", "/v1/autocomplete"]) {
      const texts = after.filter((one) => one.startsWith(`${path} `));
      expect(new Set(texts).size, `${path} ${JSON.stringify(answer)}`).toBeGreaterThanOrEqual(4);
    }
    expect(stdout).toContain("fast");
    server.close();
  }
  const { requests } = await warm(() => FAST);
  expect(requests.every(({ url }) => url.searchParams.get("key") === KEY)).toBe(true);
  // The search page also counts the filters, and that is more work for the engine.
  const searches = requests.filter(({ url }) => url.pathname === "/v1/search");
  for (const { url } of searches) {
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ count: "store", limit: "24" });
  }
});

it("opens the demo also when the search stays slow or is away", async () => {
  for (const answer of [{ status: 503 }, { delay: 600 }, { delay: Number.POSITIVE_INFINITY }]) {
    const { stdout, ms } = await warm(() => answer, { WARM_SECONDS: "2" });
    expect(ms).toBeLessThan(6000);
    expect(stdout).toContain("still slow");
    server.close();
  }
});
