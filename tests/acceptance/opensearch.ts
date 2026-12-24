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

/** Starts an empty OpenSearch of the version that Primrow uses. */
export async function startOpenSearch(): Promise<TestEngine> {
  const id = await docker(
    ...["run", "--detach", "--rm", "--publish", "127.0.0.1::9200"],
    ...["--env", "discovery.type=single-node", "--env", "DISABLE_SECURITY_PLUGIN=true"],
    ...["--env", "DISABLE_INSTALL_DEMO_CONFIG=true"],
    // As in compose.yaml. These statistics also write documents, which a test can count.
    ...["latency", "cpu", "memory"].flatMap((name) => [
      "--env",
      `search.insights.top_queries.${name}.enabled=false`,
    ]),
    ...["--env", "OPENSEARCH_JAVA_OPTS=-Xms512m -Xmx512m -XX:G1HeapRegionSize=4m"],
    "opensearchproject/opensearch:3.10.1",
  );
  const stop = async () => void (await docker("rm", "--force", "--volumes", id));
  try {
    const url = `http://${await docker("port", id, "9200/tcp")}`;
    for (let tries = 0; ; tries++) {
      const response = await fetch(
        `${url}/_cluster/health?wait_for_status=yellow&timeout=1s`,
      ).catch(() => undefined);
      if (response?.ok) break;
      if (tries === 300) throw new Error("OpenSearch did not start");
      await sleep(300);
    }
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
