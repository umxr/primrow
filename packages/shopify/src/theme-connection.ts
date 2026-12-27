import type { Keys, StoreId } from "@primrow/core";
import { type Graphql, ShopifyError } from "./api.ts";

/** The merchant sees this name in the list of the keys. */
const KEY_NAME = "Theme";

/** Liquid reads it as `app.metafields.primrow.connection`. Only our app can change it. */
const METAFIELD = { namespace: "primrow", key: "connection" };

const READ = `{
  currentAppInstallation {
    id
    metafield(namespace: "${METAFIELD.namespace}", key: "${METAFIELD.key}") { value }
  }
}`;
const WRITE = `mutation ($metafields: [MetafieldsSetInput!]!) {
  metafieldsSet(metafields: $metafields) { userErrors { code } }
}`;

interface Installed {
  currentAppInstallation: { id: string; metafield: { value: string } | null };
}
interface Written {
  metafieldsSet: { userErrors: { code: string | null }[] };
}
interface Options {
  keys: Pick<Keys, "list" | "create">;
  storeId: StoreId;
  url: string;
}

/** A value that is not correct gives nothing, so that the server writes a new one. */
function parse(value = ""): { url?: unknown; key?: unknown } {
  try {
    return JSON.parse(value) ?? {};
  } catch {
    return {};
  }
}

/**
 * Gives the block of the theme the address of the server and a public key. Makes a new key when the
 * merchant deleted the last one. Two calls for one shop must not run at the same time.
 */
export async function connectTheme(graphql: Graphql, { keys, storeId, url }: Options) {
  const { currentAppInstallation: app } = await graphql<Installed>(READ);
  const known = parse(app.metafield?.value);
  const all = await keys.list(storeId);
  const usable = all.filter(({ type, name }) => type === "public" && name === KEY_NAME);
  const present = usable.find(({ key }) => key === known.key) ?? usable[0];
  if (present && present.key === known.key && known.url === url) return;

  const { key } = present ?? (await keys.create(storeId, { type: "public", name: KEY_NAME }));
  const metafield = { ...METAFIELD, type: "json", value: JSON.stringify({ url, key }) };
  const { metafieldsSet } = await graphql<Written>(WRITE, {
    metafields: [{ ownerId: app.id, ...metafield }],
  });
  const [refusal] = metafieldsSet.userErrors;
  if (refusal)
    throw new ShopifyError(`Shopify refused the connection of the theme: ${refusal.code}`);
}
