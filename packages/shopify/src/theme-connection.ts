import { type Keys, MAX_KEYS, type StoreId } from "@primrow/core";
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

/**
 * `live`: the shoppers got products through the connection. `connected`: the theme can use the server,
 * but nobody knows if the merchant added the blocks. `waiting`: the next comparison with Shopify makes the connection. `no_address`: the server does not
 * know its public address. `too_many_keys`: the store has no space for the key of the theme.
 */
export const THEME_STATES = [
  "live",
  "connected",
  "waiting",
  "no_address",
  "too_many_keys",
] as const;
export type ThemeState = (typeof THEME_STATES)[number];

interface Installed {
  currentAppInstallation: { id: string; metafield: { value: string } | null };
}
interface Written {
  metafieldsSet: { userErrors: { code: string | null }[] };
}
export interface ConnectionOptions {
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

/** Compares the connection that the theme reads with the address and the keys of the store. */
export async function readConnection(graphql: Graphql, { keys, storeId, url }: ConnectionOptions) {
  const { currentAppInstallation: app } = await graphql<Installed>(READ);
  const known = parse(app.metafield?.value);
  const all = await keys.list(storeId);
  const usable = all.filter(({ type, name }) => type === "public" && name === KEY_NAME);
  const present = usable.find(({ key }) => key === known.key) ?? usable[0];
  const isCorrect = present !== undefined && present.key === known.key && known.url === url;
  return { appId: app.id, present, isCorrect, hasSpace: all.length < MAX_KEYS };
}

/** Changes nothing. */
export async function readThemeState(
  graphql: Graphql,
  options: ConnectionOptions & { keys: Pick<Keys, "findOwner"> },
): Promise<ThemeState> {
  const { present, isCorrect, hasSpace } = await readConnection(graphql, options);
  if (isCorrect) {
    const owner = await options.keys.findOwner(present?.key ?? "");
    return owner?.isLive ? "live" : "connected";
  }
  return present || hasSpace ? "waiting" : "too_many_keys";
}

/**
 * Gives the block of the theme the address of the server and a public key. Makes a new key when the
 * merchant deleted the last one. Two calls for one shop must not run at the same time.
 */
export async function connectTheme(graphql: Graphql, options: ConnectionOptions) {
  const { appId, present, isCorrect } = await readConnection(graphql, options);
  if (isCorrect) return;

  const { keys, storeId, url } = options;
  const { key } = present ?? (await keys.create(storeId, { type: "public", name: KEY_NAME }));
  const metafield = { ...METAFIELD, type: "json", value: JSON.stringify({ url, key }) };
  const { metafieldsSet } = await graphql<Written>(WRITE, {
    metafields: [{ ownerId: appId, ...metafield }],
  });
  const [refusal] = metafieldsSet.userErrors;
  if (refusal)
    throw new ShopifyError(`Shopify refused the connection of the theme: ${refusal.code}`);
}
