import { expect, it } from "vitest";
import { createBodyMemory } from "./body-memory.ts";

it("shares the memory between the owners, and gives it back", () => {
  const memory = createBodyMemory({ total: 10, perOwner: 6 });
  const end = memory.hold("a", 6);
  expect(memory.hold("a", 1)).toBe("perOwner");
  const endOther = memory.hold("b", 4);
  expect(memory.hold("c", 1)).toBe("total");
  if (typeof end === "string" || typeof endOther === "string") throw new Error("No memory");
  end();
  expect(memory.hold("a", 7)).toBe("perOwner");
  const next = memory.hold("a", 5);
  expect(next).toBeTypeOf("function");
  expect(memory.hold("c", 2)).toBe("total");
  expect(memory.hold("a", 1)).toBeTypeOf("function");
});
