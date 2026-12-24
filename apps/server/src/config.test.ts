import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const valid = {
  DATABASE_URL: "postgres://user:secret@localhost:5432/primrow",
  OPENSEARCH_URL: "http://localhost:9200",
};

const key = Buffer.alloc(32, 7).toString("base64");

describe("loadConfig", () => {
  it("uses port 3000 by default", () => {
    expect(loadConfig(valid).PORT).toBe(3000);
  });

  it("names the invalid setting but does not show its value", () => {
    const load = () => loadConfig({ ...valid, DATABASE_URL: "mysql://user:secret@localhost/db" });
    expect(load).toThrow("DATABASE_URL");
    expect(load).not.toThrow("secret");
  });

  it("reads more than one Shopify app", () => {
    const apps = "public:shpss_1, custom:shpss_2";
    expect(loadConfig({ ...valid, SHOPIFY_APPS: apps, ENCRYPTION_KEY: key })).toMatchObject({
      SHOPIFY_APPS: [
        { clientId: "public", secret: "shpss_1" },
        { clientId: "custom", secret: "shpss_2" },
      ],
      ENCRYPTION_KEY: Buffer.alloc(32, 7),
    });
  });

  it("knows the number of proxies only when the owner tells it", () => {
    const read = (TRUSTED_PROXIES: string) => loadConfig({ ...valid, TRUSTED_PROXIES });
    expect(["", "0", "2"].map((text) => read(text).TRUSTED_PROXIES)).toEqual([undefined, 0, 2]);
    expect(() => read("yes")).toThrow("TRUSTED_PROXIES");
  });

  it("starts without Shopify, also when Docker Compose gives empty settings", () => {
    const config = loadConfig({ ...valid, SHOPIFY_APPS: "", ENCRYPTION_KEY: "" });
    expect([config.SHOPIFY_APPS, config.ENCRYPTION_KEY]).toEqual([undefined, undefined]);
  });

  it.each([
    ["ENCRYPTION_KEY", { SHOPIFY_APPS: "id:hidden" }],
    ["SHOPIFY_APPS", { ENCRYPTION_KEY: key }],
    ["SHOPIFY_APPS", { SHOPIFY_APPS: "id:hidden,hidden", ENCRYPTION_KEY: key }],
    ["SHOPIFY_APPS", { SHOPIFY_APPS: 'id"><script>:hidden', ENCRYPTION_KEY: key }],
    ["ENCRYPTION_KEY", { SHOPIFY_APPS: "id:hidden", ENCRYPTION_KEY: "hidden" }],
  ])("refuses a wrong %s and shows no value: %j", (setting, settings) => {
    const load = () => loadConfig({ ...valid, ...settings });
    expect(load).toThrow(`${setting}: `);
    expect(load).not.toThrow("hidden");
    expect(load).not.toThrow(key);
  });
});
