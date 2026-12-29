import { randomBytes } from "node:crypto";
import { hasKeyFormat, type KeyOwner, type StoreId } from "@primrow/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CheckError, createCheckedCache, WrongKeysError } from "./checked-cache.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const newKey = () => `pk_${randomBytes(24).toString("base64url")}`;
const key = newKey();
const owner: KeyOwner = {
  ...{ id: "1", type: "public", storeId: "store" as StoreId, isLive: false },
};

/** A database with one key. */
function start() {
  const rows = new Map([[key, owner]]);
  const answer = async (key: string): Promise<KeyOwner | undefined> => rows.get(key);
  const query = vi.fn(answer);
  return { rows, query, answer, find: createCheckedCache(query, hasKeyFormat) };
}

it("asks the database one time for many requests with the same key", async () => {
  const { find, query } = start();
  const found = await Promise.all(Array.from({ length: 100 }, () => find(key)));
  expect(new Set(found)).toEqual(new Set([owner]));
  vi.advanceTimersByTime(4000);
  expect(await find(key)).toBe(owner);
  expect(query).toHaveBeenCalledOnce();
});

it("refuses a deleted key in less than 10 seconds, also for a key with few requests", async () => {
  for (const pauseMs of [100, 9900]) {
    const { find, rows } = start();
    expect(await find(key)).toBe(owner);
    rows.delete(key);
    for (let ms = 0; ms < 9900; ms += pauseMs) {
      vi.advanceTimersByTime(pauseMs);
      await find(key);
    }
    expect(await find(key), `one request each ${pauseMs} ms`).toBeUndefined();
  }
});

it("does not ask the database for each request with a wrong key", async () => {
  const { find, query } = start();
  for (const text of ["", "x", "pk_wrong", `${key}x`, "a".repeat(10_000)]) {
    expect(await find(text)).toBeUndefined();
  }
  expect(query, "a text that cannot be a key").not.toHaveBeenCalled();

  const wrong = newKey();
  for (let i = 0; i < 100; i++) expect(await find(wrong)).toBeUndefined();
  expect(query).toHaveBeenCalledOnce();
});

it("limits the queries for random keys, and a known key does not notice it", async () => {
  const { find, query } = start();
  await find(key);
  vi.advanceTimersByTime(6000);
  const results = await Promise.allSettled(Array.from({ length: 5000 }, () => find(newKey())));
  expect(query.mock.calls.length).toBeLessThan(500);
  const errors = results.flatMap((result) => (result.status === "rejected" ? result.reason : []));
  expect(errors.length).toBeGreaterThan(4500);
  expect(errors.every((error) => error instanceof CheckError)).toBe(true);
  expect(await find(key)).toBe(owner);
});

it("counts only the wrong keys of a client, and lets the other clients continue", async () => {
  const { find, query, rows } = start();
  const wrong = await Promise.allSettled(
    Array.from({ length: 1000 }, () => find(newKey(), "attacker")),
  );
  expect(query.mock.calls.length).toBeLessThanOrEqual(110);
  const errors = wrong.flatMap((result) => (result.status === "rejected" ? result.reason : []));
  expect(errors.length).toBeGreaterThanOrEqual(890);
  expect(errors.every((error) => error instanceof WrongKeysError && error.waitS > 0)).toBe(true);
  expect(await find(key, "shopper")).toBe(owner);
  expect(await find(key, "attacker"), "a known key").toBe(owner);

  // For example the server of an agency with many stores.
  for (let i = 0; i < 300; i++) {
    const correct = newKey();
    rows.set(correct, owner);
    expect(await find(correct, "agency")).toBe(owner);
  }
});

it("continues with a known key for one hour while the database is down", async () => {
  const { find, query, answer } = start();
  await find(key);
  query.mockRejectedValue(Object.assign(new Error("text"), { code: "ECONNREFUSED" }));
  await expect(find(newKey())).rejects.toThrow(new CheckError("ECONNREFUSED"));
  for (let minute = 1; minute < 60; minute++) {
    vi.advanceTimersByTime(60_000);
    expect(await find(key), `minute ${minute}`).toBe(owner);
  }
  vi.advanceTimersByTime(120_000);
  await expect(find(key)).rejects.toThrow(CheckError);
  query.mockImplementation(answer);
  vi.advanceTimersByTime(6000);
  expect(await find(key)).toBe(owner);
});

it("does not make the shoppers wait again and again for a database that is slow to fail", async () => {
  const { find, query, rows, answer } = start();
  await find(key);
  query.mockImplementation(
    () => new Promise((_, reject) => setTimeout(reject, 2000, new Error("timeout"))),
  );
  vi.advanceTimersByTime(6000);
  const first = find(key);
  await vi.advanceTimersByTimeAsync(2000);
  expect(await first).toBe(owner);
  // Real time does not pass here, so a request that waits for the database never ends.
  for (let second = 0; second < 30; second++) {
    expect(await find(key)).toBe(owner);
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(query.mock.calls.length).toBeLessThan(10);

  query.mockImplementation(answer);
  rows.delete(key);
  for (let second = 0; second < 9; second++) {
    await find(key);
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(await find(key)).toBeUndefined();
});

it("gives the query the known value", async () => {
  const query = vi.fn(async (key: string, known?: object) => known ?? { key });
  const find = createCheckedCache(query);
  const first = await find("a");
  expect(query).toHaveBeenLastCalledWith("a", undefined);
  vi.advanceTimersByTime(6000);
  expect(await find("a")).toBe(first);
  expect(query).toHaveBeenLastCalledWith("a", first);
});
