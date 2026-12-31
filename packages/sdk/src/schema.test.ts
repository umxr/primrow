import { expect, it } from "vitest";
import { createTypes, readTypes } from "../scripts/types.ts";

it("has the types of the present API", async () => {
  const isEqual = (await readTypes()) === (await createTypes());
  expect(isEqual, "Run: bun run --filter @primrow/sdk types").toBe(true);
});
