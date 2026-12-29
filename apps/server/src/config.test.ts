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

  it("limits the events of a day also without a setting, and never below a few requests", () => {
    const read = (MAX_EVENTS_PER_DAY?: string) =>
      loadConfig({ ...valid, MAX_EVENTS_PER_DAY }).MAX_EVENTS_PER_DAY;
    expect([read(), read(""), read("5000")]).toEqual([200_000, 200_000, 5000]);
    for (const wrong of ["0", "999", "many", "1.5"]) {
      expect(() => read(wrong)).toThrow("MAX_EVENTS_PER_DAY");
    }
  });

  it("limits the events of all stores together also without a setting", () => {
    const read = (MAX_KEPT_EVENTS?: string) =>
      loadConfig({ ...valid, MAX_KEPT_EVENTS }).MAX_KEPT_EVENTS;
    expect([read(), read(""), read("5000000")]).toEqual([20_000_000, 20_000_000, 5_000_000]);
    for (const wrong of ["0", "9999", "many", "1.5"]) {
      expect(() => read(wrong)).toThrow("MAX_KEPT_EVENTS");
    }
  });

  describe("the sign-in without a platform", () => {
    const settings = {
      PUBLIC_URL: "https://search.example.com/",
      SMTP_URL: "smtps://user:hidden@mail.example.com",
      EMAIL_FROM: "Primrow <primrow@example.com>",
      TRUSTED_PROXIES: "1",
    };
    const load = (changes: object) => loadConfig({ ...valid, ...settings, ...changes });

    it("reads the origin of the server", () => {
      expect(load({}).PUBLIC_URL).toBe("https://search.example.com");
      expect(load({ PUBLIC_URL: "http://localhost:3000" }).PUBLIC_URL).toBe(
        "http://localhost:3000",
      );
      const empty = { PUBLIC_URL: "", SMTP_URL: "", EMAIL_FROM: "" };
      expect(load(empty).PUBLIC_URL).toBeUndefined();
    });

    it("needs the number of proxies, which can be 0", () => {
      expect(() => load({ TRUSTED_PROXIES: "" })).toThrow(
        "TRUSTED_PROXIES: Necessary, because SMTP_URL has a value",
      );
      expect(load({ TRUSTED_PROXIES: "0" }).TRUSTED_PROXIES).toBe(0);
    });

    it("needs the address of the server, but this address does not need the sign-in", () => {
      expect(() => load({ PUBLIC_URL: "" })).toThrow("PUBLIC_URL");
      const alone = load({ SMTP_URL: "", EMAIL_FROM: "" });
      expect([alone.PUBLIC_URL, alone.SMTP_URL]).toEqual(["https://search.example.com", undefined]);
      // The reason is the setting that needs the others.
      const google = { SMTP_URL: "", GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com" };
      expect(() => load(google)).toThrow("SMTP_URL: Necessary, because EMAIL_FROM has a value");
      expect(() => load({ ...google, EMAIL_FROM: "" })).toThrow("because GOOGLE_CLIENT_ID has");
    });

    it.each([
      ["PUBLIC_URL", "http://search.example.com"],
      ["PUBLIC_URL", "http://localhost.example.com"],
      ["PUBLIC_URL", "https://search.example.com/admin"],
      ["PUBLIC_URL", "https://user:hidden@search.example.com"],
      ["SMTP_URL", "https://hidden.example.com"],
      ["SMTP_URL", "smtp://"],
      ["SMTP_URL", "smtp:hidden"],
      ["SMTP_URL", ""],
      ["EMAIL_FROM", "hidden"],
      ["EMAIL_FROM", "<hidden@example.com"],
      ["EMAIL_FROM", "hidden@example.com>"],
      ["EMAIL_FROM", "a@example.com\r\nBcc: hidden@example.com"],
      ["EMAIL_FROM", ""],
    ])("refuses a wrong %s and shows no value: %j", (name, value) => {
      expect(() => load({ [name]: value })).toThrow(name);
      expect(() => load({ [name]: value })).not.toThrow("hidden");
    });
  });

  describe("the sign-in with Google", () => {
    const settings = {
      PUBLIC_URL: "https://search.example.com",
      SMTP_URL: "smtps://mail.example.com",
      EMAIL_FROM: "primrow@example.com",
      TRUSTED_PROXIES: "1",
      GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "hidden",
    };
    const load = (changes: object) => loadConfig({ ...valid, ...settings, ...changes });

    it("is optional", () => {
      expect(load({}).GOOGLE_CLIENT_ID).toBe(settings.GOOGLE_CLIENT_ID);
      const empty = { GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" };
      expect(load(empty).GOOGLE_CLIENT_ID).toBeUndefined();
    });

    it.each([
      ["GOOGLE_CLIENT_ID", { GOOGLE_CLIENT_ID: "" }],
      ["GOOGLE_CLIENT_SECRET", { GOOGLE_CLIENT_SECRET: "" }],
      ["PUBLIC_URL", { PUBLIC_URL: "", SMTP_URL: "", EMAIL_FROM: "" }],
    ])("tells that %s is missing, and shows no value", (name, changes) => {
      expect(() => load(changes)).toThrow(name);
      expect(() => load(changes)).not.toThrow("hidden");
    });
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
