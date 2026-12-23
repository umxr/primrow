import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const valid = {
  DATABASE_URL: "postgres://user:secret@localhost:5432/primrow",
  OPENSEARCH_URL: "http://localhost:9200",
};

describe("loadConfig", () => {
  it("uses port 3000 by default", () => {
    expect(loadConfig(valid).PORT).toBe(3000);
  });

  it("names the invalid setting but does not show its value", () => {
    const load = () => loadConfig({ ...valid, DATABASE_URL: "mysql://user:secret@localhost/db" });
    expect(load).toThrow("DATABASE_URL");
    expect(load).not.toThrow("secret");
  });
});
