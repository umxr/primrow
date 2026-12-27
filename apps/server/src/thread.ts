import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";

interface ThreadOptions {
  /** For the log. */
  name: string;
  /** The thread gets a message then, and must complete its work. */
  signal: AbortSignal;
  log: (message: string) => void;
  data?: unknown;
  /** The time before a new start after a failure. */
  pauseMs?: number;
}

/** Runs a file in its own thread until the signal, and starts it again after a failure. */
export async function runInThread(
  file: URL,
  { name, signal, log, data, pauseMs = 5000 }: ThreadOptions,
) {
  while (!signal.aborted) {
    const thread = new Worker(file, { workerData: data });
    const stop = () => thread.postMessage("stop");
    signal.addEventListener("abort", stop, { once: true });
    await new Promise<void>((resolve) =>
      thread
        // The message of an error can contain data.
        .on("error", (error: Error & { code?: string }) =>
          log(`The thread for the ${name} stopped: ${error.code ?? error.name}`),
        )
        .on("exit", () => resolve()),
    );
    signal.removeEventListener("abort", stop);
    await sleep(pauseMs, undefined, { signal }).catch(() => {});
  }
}
