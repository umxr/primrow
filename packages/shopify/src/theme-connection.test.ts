import type { Keys, StoreId } from "@primrow/core";
import { describe, expect, it } from "vitest";
import type { Graphql } from "./api.ts";
import { connectTheme, readThemeState } from "./theme-connection.ts";

const url = "https://search.example.com";
const storeId = "store" as StoreId;

/** Connects a theme, and gives what the server wrote into the metafield. */
async function connect({ value = "", keys = [] as object[], refusal = "" }) {
  let written: unknown;
  const graphql = (async (query: string, variables: { metafields: { value: string }[] }) => {
    if (!query.includes("metafieldsSet")) {
      return { currentAppInstallation: { id: "1", metafield: value ? { value } : null } };
    }
    written = JSON.parse(variables.metafields[0]?.value ?? "");
    return { metafieldsSet: { userErrors: refusal ? [{ code: refusal }] : [] } };
  }) as Graphql;
  const store = { list: async () => keys, create: async () => ({ key: "pk_new" }) };
  await connectTheme(graphql, { keys: store as unknown as Keys, storeId, url });
  return written;
}

describe("the connection of the theme", () => {
  it.each(["{broken", "null", "5", "[]", `{"url":5}`])("replaces the value %s", async (value) => {
    expect(await connect({ value })).toEqual({ url, key: "pk_new" });
  });

  it("never gives a secret key to the theme", async () => {
    const secret = { type: "secret", name: "Theme", key: "sk_1" };
    const value = JSON.stringify({ url, key: secret.key });
    expect(await connect({ value, keys: [secret] })).toEqual({ url, key: "pk_new" });
  });

  it("does not use a key that the merchant made for a different purpose", async () => {
    const other = { type: "public", name: "Website", key: "pk_1" };
    expect(await connect({ keys: [other] })).toEqual({ url, key: "pk_new" });
  });

  it("tells that Shopify refused the connection", async () => {
    await expect(connect({ refusal: "INVALID_VALUE" })).rejects.toThrow("INVALID_VALUE");
  });
});

describe("the state of the connection", () => {
  const others = Array.from({ length: 49 }, (_, i) => ({ type: "secret", name: `Key ${i}` }));
  const theme = { type: "public", name: "Theme", key: "pk_1" };
  it.each([
    ["connected", { url, key: "pk_1" }, [...others, theme]],
    ["live", { url, key: "pk_live" }, [...others, { ...theme, key: "pk_live" }]],
    // The shoppers do not get the products from the new address yet.
    ["waiting", { url: "https://old.example.com", key: "pk_live" }, [{ ...theme, key: "pk_live" }]],
    ["waiting", { url: "https://old.example.com", key: "pk_1" }, [...others, theme]],
    ["waiting", { url, key: "pk_deleted" }, others],
    ["too_many_keys", { url, key: "pk_deleted" }, [...others, { ...theme, name: "Website" }]],
  ])("is %s for %j", async (state, value, keys) => {
    const metafield = { value: JSON.stringify(value) };
    const graphql = (async () => ({ currentAppInstallation: { id: "1", metafield } })) as Graphql;
    const findOwner = async (key: string) => ({ isLive: key === "pk_live" });
    const store = { list: async () => keys, findOwner } as unknown as Keys;
    expect(await readThemeState(graphql, { keys: store, storeId, url })).toBe(state);
  });
});
