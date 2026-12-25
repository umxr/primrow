import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["{apps,packages}/*/src/**/*.test.ts", "tests/acceptance/**/*.test.ts"],
    globalSetup: "tests/containers.ts",
    // The computers of GitHub are slow, and some tests make more than one index.
    testTimeout: 20_000,
  },
});
