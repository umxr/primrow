/**
 * The only contract between Primrow and a search engine.
 * No code outside this package may import an engine client.
 */
export interface SearchEngine {
  /** Rejects if the engine cannot serve searches. */
  ping(): Promise<void>;
  close(): Promise<void>;
}
