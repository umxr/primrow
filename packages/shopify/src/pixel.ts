import type { StoreId } from "@primrow/core";
import { type Graphql, ShopifyError } from "./api.ts";
import { type ConnectionOptions, readConnection } from "./theme-connection.ts";

/** The merchant gives them together. Without one of them, Shopify refuses the pixel. */
const SCOPES = ["write_pixels", "read_customer_events"];

/**
 * `off`: the merchant did not give the permission. `waiting`: the pixel does not have the address and
 * the key of the theme yet, and the next comparison with Shopify corrects this.
 */
export const PIXEL_STATES = ["on", "waiting", "off"] as const;
export type PixelState = (typeof PIXEL_STATES)[number];

interface Pixel {
  id: string;
  settings: string | { url?: string; key?: string };
}
type Changed = Record<string, { userErrors: { code: string | null }[] }>;

const READ_SCOPES = "{ currentAppInstallation { accessScopes { handle } } }";
const READ = "{ webPixel { id settings } }";
const CREATE = `mutation ($webPixel: WebPixelInput!) {
  webPixelCreate(webPixel: $webPixel) { userErrors { code } }
}`;
const UPDATE = `mutation ($id: ID!, $webPixel: WebPixelInput!) {
  webPixelUpdate(id: $id, webPixel: $webPixel) { userErrors { code } }
}`;
const DELETE = "mutation ($id: ID!) { webPixelDelete(id: $id) { userErrors { code } } }";
const REVOKE = `mutation ($scopes: [String!]!) {
  appRevokeAccessScopes(scopes: $scopes) { userErrors { code } }
}`;

async function change(graphql: Graphql, query: string, variables: Record<string, unknown>) {
  const answer = await graphql<Changed>(query, variables);
  const [refusal] = Object.values(answer).flatMap(({ userErrors }) => userErrors);
  if (refusal) throw new ShopifyError(`Shopify refused the pixel: ${refusal.code}`);
}

/** Gives the parts of the permission that the app has. */
async function readScopes(graphql: Graphql) {
  type Answer = { currentAppInstallation: { accessScopes: { handle: string }[] } };
  const { currentAppInstallation } = await graphql<Answer>(READ_SCOPES);
  const given = currentAppInstallation.accessScopes.map(({ handle }) => handle);
  return SCOPES.filter((scope) => given.includes(scope));
}

/** Shopify answers with an error when the app has no pixel. */
async function readPixel(graphql: Graphql): Promise<Pixel | undefined> {
  try {
    return (await graphql<{ webPixel: Pixel | null }>(READ)).webPixel ?? undefined;
  } catch (error) {
    if (error instanceof ShopifyError && error.codes.includes("RESOURCE_NOT_FOUND")) return;
    throw error;
  }
}

async function compare(graphql: Graphql, options: ConnectionOptions) {
  if ((await readScopes(graphql)).length < SCOPES.length) return { state: "off" as const };
  const { present, isCorrect } = await readConnection(graphql, options);
  if (!present || !isCorrect) return { state: "waiting" as const };
  const wanted = { url: options.url, key: present.key };
  const pixel = await readPixel(graphql);
  const { settings } = pixel ?? {};
  const known = typeof settings === "string" ? JSON.parse(settings) : settings;
  const isOn = known?.url === wanted.url && known.key === wanted.key;
  return { state: isOn ? ("on" as const) : ("waiting" as const), pixel, wanted };
}

const active = new Map<StoreId, Promise<void>>();
/**
 * Works on the pixel of a store only after the work before it ended. Without this, a comparison could
 * make a new pixel after a stop deleted the old one, and before the app gave its permission back. The
 * app cannot delete that pixel, so it would count for ever.
 *
 * This is not a lock in the database, because a lock needs a connection during the calls to Shopify,
 * and the imports and the merchants need the same connections. So it does not see a second server
 * process.
 */
export async function inPixelTurn<T>(storeId: StoreId, work: () => Promise<T>): Promise<T> {
  while (active.has(storeId)) await active.get(storeId);
  const result = work();
  const end = () => void active.delete(storeId);
  active.set(storeId, result.then(end, end));
  return result;
}

/**
 * For a comparison. It does nothing while a merchant changes the pixel, because the next comparison
 * comes soon. If it waited, one store could take the places of all comparisons.
 */
export async function ifPixelIsFree(storeId: StoreId, work: () => Promise<void>): Promise<void> {
  if (!active.has(storeId)) await inPixelTurn(storeId, work);
}

/** Changes nothing. */
export const readPixelState = async (graphql: Graphql, options: ConnectionOptions) =>
  (await compare(graphql, options)).state;

/**
 * The permission of the merchant is the wish for the pixel, so no table keeps it. With it, this gives
 * the pixel the address and the key of the theme.
 */
export async function keepPixel(graphql: Graphql, options: ConnectionOptions): Promise<PixelState> {
  const { state, pixel, wanted } = await compare(graphql, options);
  if (state !== "waiting" || !wanted) return state;
  const webPixel = { settings: JSON.stringify(wanted) };
  try {
    await (pixel
      ? change(graphql, UPDATE, { id: pixel.id, webPixel })
      : change(graphql, CREATE, { webPixel }));
  } catch (error) {
    // Shopify permits one pixel. A different start at the same time possibly made it.
    if (pixel || (await readPixelState(graphql, options)) !== "on") throw error;
  }
  return "on";
}

/**
 * Gives the permission back, so that no later comparison makes the pixel again. A merchant who moves
 * to a different app of ours has two for some time, and this must also end the pixel of the first one:
 * each pixel gives an order its own ID, so the order would count two times.
 */
export async function removePixel(graphql: Graphql) {
  const scopes = await readScopes(graphql);
  if (scopes.length === 0) return;
  const pixel = await readPixel(graphql);
  if (pixel) await change(graphql, DELETE, { id: pixel.id });
  await change(graphql, REVOKE, { scopes });
}
