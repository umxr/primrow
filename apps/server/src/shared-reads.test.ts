import { expect, it } from "vitest";
import { shareReads } from "./shared-reads.ts";

/** Reads that end when the test tells it. */
function start() {
  const reads: PromiseWithResolvers<string>[] = [];
  const read = shareReads((_key: string) => {
    const one = Promise.withResolvers<string>();
    reads.push(one);
    return one.promise;
  });
  return { read, reads };
}
const soon = () => new Promise((resolve) => setImmediate(resolve));

it("shares the next read, and never one that is active", async () => {
  const { read, reads } = start();
  const first = read("a");
  const later = [read("a"), read("a"), read("a")];
  await soon();
  expect(reads).toHaveLength(1);

  reads[0]?.resolve("old");
  expect(await first).toBe("old");
  await soon();
  expect(reads).toHaveLength(2);
  // This call comes after the start of the second read.
  const last = read("a");
  reads[1]?.resolve("new");
  expect(await Promise.all(later)).toEqual(["new", "new", "new"]);
  await soon();
  reads[2]?.resolve("newest");
  expect(await last).toBe("newest");
  expect(reads).toHaveLength(3);
});

it("reads again after a failure, and different keys do not wait", async () => {
  const { read, reads } = start();
  const first = read("a");
  const second = read("a");
  const other = read("b");
  expect(reads).toHaveLength(2);
  reads[1]?.resolve("other");
  expect(await other).toBe("other");

  reads[0]?.reject(new Error("no database"));
  await expect(first).rejects.toThrow("no database");
  await soon();
  reads[2]?.resolve("value");
  expect(await second).toBe("value");
});
