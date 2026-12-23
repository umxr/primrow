import { Client } from "@opensearch-project/opensearch";
import type { SearchEngine } from "./engine.ts";

export interface OpenSearchOptions {
  url: string;
  requestTimeoutMs?: number;
}

export function createOpenSearchEngine(options: OpenSearchOptions): SearchEngine {
  const client = new Client({
    node: options.url,
    requestTimeout: options.requestTimeoutMs ?? 2000,
    maxRetries: 0,
  });

  return {
    async ping() {
      const { body } = await client.cluster.health();
      if (body.status === "red") {
        throw new Error("OpenSearch cluster status is red");
      }
    },
    async close() {
      await client.close();
    },
  };
}
