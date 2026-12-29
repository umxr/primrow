import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRateLimiter } from "./rate-limiter.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const countAllowed = (limit: (name: string) => number, name: string, requests: number) =>
  Array.from({ length: requests }, () => limit(name)).filter((waitS) => waitS === 0).length;

it("accepts a burst, and then only the regular number of requests", () => {
  const limit = createRateLimiter({ perSecond: 100, burst: 200 });
  expect(countAllowed(limit, "a", 1000)).toBe(200);
  vi.advanceTimersByTime(500);
  expect(countAllowed(limit, "a", 1000)).toBe(50);
  vi.advanceTimersByTime(60_000);
  expect(countAllowed(limit, "a", 1000), "a quiet time gives one burst at most").toBe(200);
});

it("tells the time until the next request can continue", () => {
  const limit = createRateLimiter({ perSecond: 2, burst: 1 });
  expect(limit("a")).toBe(0);
  const waitS = limit("a");
  expect(waitS).toBeCloseTo(0.5);
  vi.advanceTimersByTime(waitS * 1000 - 10);
  expect(limit("a")).toBeGreaterThan(0);
  vi.advanceTimersByTime(10);
  expect(limit("a")).toBe(0);
});

it("counts each name separately", () => {
  const limit = createRateLimiter({ perSecond: 1, burst: 5 });
  expect(countAllowed(limit, "busy", 100)).toBe(5);
  expect(countAllowed(limit, "quiet", 3)).toBe(3);
});

it("forgets a name after a quiet time", () => {
  const limit = createRateLimiter({ perSecond: 100, burst: 200 });
  for (let name = 0; name < 50; name++) limit(`old ${name}`);
  vi.advanceTimersByTime(1000);
  limit("new");
  expect(limit.countNames()).toBe(51);
  vi.advanceTimersByTime(1000);
  limit("new");
  expect(limit.countNames()).toBe(1);
});

it("takes more from a request that costs more", () => {
  const limit = createRateLimiter({ perSecond: 1, burst: 10 });
  expect([limit("a", 8), limit("a", 2)]).toEqual([0, 0]);
  expect(Math.ceil(limit("a", 5))).toBe(5);
  expect(limit("b", 10)).toBe(0);
});

it("tells the time to wait without a use of the bucket, and takes tokens back", () => {
  const limit = createRateLimiter({ perSecond: 1, burst: 2 });
  for (let i = 0; i < 10; i++) expect(limit.waitS("a")).toBe(0);
  expect(limit.countNames()).toBe(0);
  expect([limit("a"), limit("a")]).toEqual([0, 0]);
  expect(limit.waitS("a")).toBeCloseTo(1);
  limit.giveBack("a");
  expect(limit.waitS("a")).toBe(0);
  for (let i = 0; i < 10; i++) limit.giveBack("a");
  expect(countAllowed(limit, "a", 100), "never more than one burst").toBe(2);
});
