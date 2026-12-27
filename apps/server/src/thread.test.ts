import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { runInThread } from "./thread.ts";

const program = (text: string) => new URL(`data:text/javascript,${encodeURIComponent(text)}`);

it("starts a thread again after a failure, and does not log the message of the error", async () => {
  const stop = new AbortController();
  const log = vi.fn();
  const file = program(`throw Object.assign(new Error("A secret"), { code: "BROKEN" })`);
  const run = runInThread(file, { name: "webhooks", signal: stop.signal, log, pauseMs: 20 });
  await vi.waitFor(() => expect(log.mock.calls.length).toBeGreaterThan(2), 5000);
  expect(new Set(log.mock.calls.flat())).toEqual(
    new Set(["The thread for the webhooks stopped: BROKEN"]),
  );
  stop.abort();
  await run;
});

it("waits until the thread completes its work after the signal", async () => {
  const stop = new AbortController();
  const log = vi.fn();
  const shared = new Int32Array(new SharedArrayBuffer(8));
  const file = program(`
    import { parentPort, workerData } from "node:worker_threads";
    Atomics.store(workerData, 0, 1);
    parentPort.once("message", () => setTimeout(() => Atomics.store(workerData, 1, 1), 200));
  `);
  const run = runInThread(file, { name: "webhooks", signal: stop.signal, log, data: shared });
  await vi.waitFor(() => expect(shared[0]).toBe(1), 5000);
  await sleep(100);
  expect(shared[1]).toBe(0);
  stop.abort();
  await run;
  expect(shared[1]).toBe(1);
  expect(log).not.toHaveBeenCalled();
});

it("starts nothing after the signal", async () => {
  const log = vi.fn();
  const file = program(`throw new Error()`);
  await runInThread(file, { name: "webhooks", signal: AbortSignal.abort(), log });
  expect(log).not.toHaveBeenCalled();
});
