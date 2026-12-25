import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();

export interface TestEngine {
  url: string;
  /** Sends a request that Primrow does not send, for example to delete all data. */
  request(method: string, path: string): Promise<string>;
  /** The engine keeps its data and its address, but gives no answer. */
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
}

const runEngine = (heap: string, ...options: string[]) =>
  docker(
    ...["run", "--detach", "--rm", "--publish", "127.0.0.1::9200", ...options],
    ...["--env", "discovery.type=single-node", "--env", "DISABLE_SECURITY_PLUGIN=true"],
    ...["--env", "DISABLE_INSTALL_DEMO_CONFIG=true"],
    // As in compose.yaml. These statistics also write documents, which a test can count.
    ...["latency", "cpu", "memory"].flatMap((name) => [
      "--env",
      `search.insights.top_queries.${name}.enabled=false`,
    ]),
    ...["--env", `OPENSEARCH_JAVA_OPTS=-Xms${heap} -Xmx${heap} -XX:G1HeapRegionSize=4m`],
    "opensearchproject/opensearch:3.10.1",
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
  const name = process.env.SHARED_TEST_ENGINE;
  if (!name) throw new Error("Only a test of Vitest can share an engine");
  // Docker accepts a name one time, so only the first test file starts the engine. The heap is
  // larger than in compose.yaml, because many test files use the engine at the same time.
  await runEngine("1g", "--name", name).catch((error) => {
    if (!String(error).includes("already in use")) throw error;
  });
  for (let tries = 0; ; tries++) {
    // The container of a different test file can have a name before it has a port.
    const address = await docker("port", name, "9200/tcp").catch(() => "");
    if (address) {
      const url = `http://${address}`;
      await waitUntilReady(url);
      return { url };
    }
    if (tries === 100) throw new Error("OpenSearch has no port");
    await sleep(100);
  }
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
