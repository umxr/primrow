import { setTimeout as sleep } from "node:timers/promises";
import { docker, startContainer } from "./docker.ts";

export interface TestEngine {
  url: string;
  /** Sends a request that Primrow does not send, for example to delete all data. */
  request(method: string, path: string): Promise<string>;
  /** The engine keeps its data and its address, but gives no answer. */
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
}

export const OPENSEARCH_IMAGE = "opensearchproject/opensearch:3.10.1";

const runEngine = (heap: string, ...options: string[]) =>
  startContainer(
    ...["--publish", "127.0.0.1::9200", ...options],
    ...["--env", "discovery.type=single-node", "--env", "DISABLE_SECURITY_PLUGIN=true"],
    ...["--env", "DISABLE_INSTALL_DEMO_CONFIG=true"],
    // As in compose.yaml. These statistics also write documents, which a test can count.
    ...["latency", "cpu", "memory"].flatMap((name) => [
      "--env",
      `search.insights.top_queries.${name}.enabled=false`,
    ]),
    ...["--env", `OPENSEARCH_JAVA_OPTS=-Xms${heap} -Xmx${heap} -XX:G1HeapRegionSize=4m`],
    OPENSEARCH_IMAGE,
  );

async function waitUntilReady(url: string) {
  for (let tries = 0; ; tries++) {
    const response = await fetch(`${url}/_cluster/health?wait_for_status=yellow&timeout=1s`).catch(
      () => undefined,
    );
    if (response?.ok) return;
    if (tries === 300) throw new Error("OpenSearch did not start");
    await sleep(300);
  }
}

/**
 * Gives the one engine of this test run, which is much faster than a new engine for each test file.
 * It has the indexes of other test files. A test needs `startOpenSearch` when it looks at all
 * indexes, stops the engine, changes its settings, or makes an index that has no place.
 */
export async function shareOpenSearch(): Promise<Pick<TestEngine, "url">> {
  const run = process.env.TEST_RUN_PID;
  if (!run) throw new Error("Only a test of Vitest can share an engine");
  const name = `primrow-test-${run}`;
  // Docker accepts a name one time, so only the first test file starts the engine. The heap is
  // larger than in compose.yaml, because many test files use the engine at the same time.
  let problem = "";
  const start = () =>
    runEngine("1g", "--name", name).catch((error) => {
      // This can also be the port, which a different program got first.
      if (!String(error).includes("already in use")) throw error;
      problem = String(error);
    });
  await start();
  // A busy computer can need a long time for the start in a different test file. The setup of a test
  // file can have 120 seconds.
  const end = Date.now() + 90_000;
  while (Date.now() < end) {
    // A container has a name before it has a port. It goes away when its start fails, and then the
    // other test files must not wait for it.
    const address = await docker("port", name, "9200/tcp").catch(async (error) => {
      problem = String(error);
      if (problem.includes("No such container")) await start();
      return "";
    });
    if (address) {
      const url = `http://${address}`;
      await waitUntilReady(url);
      return { url };
    }
    await sleep(300);
  }
  throw new Error(`OpenSearch has no port. ${problem}`);
}

/** Starts an empty OpenSearch of the version that Primrow uses. */
export async function startOpenSearch(): Promise<TestEngine> {
  const id = await runEngine("512m");
  const stop = async () => void (await docker("rm", "--force", "--volumes", id));
  try {
    const url = `http://${await docker("port", id, "9200/tcp")}`;
    await waitUntilReady(url);
    return {
      url,
      async request(method, path) {
        const response = await fetch(url + path, { method });
        const text = await response.text();
        if (!response.ok) throw new Error(`OpenSearch refused ${method} ${path}: ${text}`);
        return text;
      },
      pause: async () => void (await docker("pause", id)),
      resume: async () => void (await docker("unpause", id)),
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
