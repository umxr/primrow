import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWrongLimiter } from "./wrong-limiter.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const countAllowed = (limit: (name: string) => number, nameOf: (id: number) => string) =>
  Array.from({ length: 1000 }, (_, id) => limit(nameOf(id))).filter((waitS) => waitS === 0).length;
const network = (id: number) => `2001:db8:1:${id.toString(16)}`;

it("limits all networks of one customer together, and other customers separately", () => {
  const limit = createWrongLimiter();
  expect(countAllowed(limit, network)).toBe(200);
  expect(limit.waitS(network(5000)), "a new network").toBeGreaterThan(0);
  expect(limit("2001:db8:2:1")).toBe(0);
  expect(countAllowed(limit, () => "192.0.2.1")).toBe(100);
  expect(limit("192.0.2.2")).toBe(0);
  vi.advanceTimersByTime(1000);
  expect(countAllowed(limit, network)).toBe(40);
});

it("lets the other networks continue when only one sends wrong ones", () => {
  const limit = createWrongLimiter();
  for (let second = 0; second < 60; second++) {
    countAllowed(limit, () => network(1));
    vi.advanceTimersByTime(1000);
  }
  countAllowed(limit, () => network(1));
  expect(limit(network(1))).toBeGreaterThan(0);
  expect(limit(network(2))).toBe(0);
});

it("takes nothing for something that was correct", () => {
  const limit = createWrongLimiter();
  for (let id = 0; id < 1000; id++) {
    expect(limit(network(id % 5))).toBe(0);
    limit.giveBack(network(id % 5));
  }
});
