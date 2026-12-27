import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["{apps,packages}/*/src/**/*.test.ts", "tests/acceptance/**/*.test.ts"],
    globalSetup: "tests/containers.ts",
    // The computers of GitHub are slow, and some tests wait up to 30 seconds for one step. A test
    // must live longer than its waits, because only the wait tells which step failed.
    testTimeout: 60_000,
  },
});
