// Tells Primrow the searches and the clicks of a shopper who permits the analytics of the shop.
import { Connection, VISIT } from "./primrow-api.js";

/** @typedef {import("./primrow-api.js").Search} Search */
/** @typedef {import("./primrow-api.js").Click} Click */
/**
 * The part of Shopify that knows the answer of the shopper. It is absent on a different website.
 *
 * @typedef {object} Shopify
 * @property {boolean} [designMode] The page is in the theme editor.
 * @property {boolean} [visualPreviewMode] The page is a picture of a block in the theme editor.
 * @property {{ role?: string }} [theme] Shopify does not document it. The shoppers see the role "main".
 * @property {{ analyticsProcessingAllowed(): boolean }} [customerPrivacy]
 * @property {(features: { name: string, version: string }[], done: () => void) => void} [loadFeatures]
 */

/** A visit ends after this time without an action. */
const VISIT_MS = 30 * 60_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** The texts of one visit that the browser keeps. */
const MAX_TEXTS = 50;
/** The actions that wait for the answer of the shopper. */
const MAX_WAITING = 20;

const shopify = () => /** @type {{ Shopify?: Shopify }} */ (window).Shopify;

/** @type {Promise<void> | undefined} */
let loading;
const loadConsent = () =>
  (loading ??= new Promise((resolve) => {
    const { customerPrivacy, loadFeatures } = shopify() ?? {};
    if (customerPrivacy || !loadFeatures) return resolve();
    loadFeatures([{ name: "consent-tracking-api", version: "1.0" }], () => resolve());
  }));

/**
 * The random IDs of this visit and of its searches. A text has the same ID during the full visit, so
 * the next page of a search is not a new search.
 *
 * @returns {{ id: string, time: number, searches: Record<string, string> }}
 */
function readVisit() {
  try {
    const visit = JSON.parse(localStorage.getItem(VISIT) ?? "");
    const isActive = Math.abs(Date.now() - visit.time) < VISIT_MS;
    if (isActive && UUID.test(visit.id) && visit.searches) return visit;
  } catch {
    // There is no visit, or a different script uses the same name.
  }
  return { id: crypto.randomUUID(), time: 0, searches: {} };
}

function forgetVisit() {
  try {
    localStorage.removeItem(VISIT);
  } catch {
    // A browser that forbids the access has no visit.
  }
}

/** The browser keeps no visit without the consent, and no old one. */
export async function prepare() {
  await loadConsent();
  const isAllowed = shopify()?.customerPrivacy?.analyticsProcessingAllowed() ?? false;
  if (!isAllowed || readVisit().time === 0) forgetVisit();
}

/** @type {Parameters<typeof tell>[]} */
let waiting = [];

/**
 * Without the consent, this sends nothing. The page remembers the action, because the shopper can
 * answer after the first search.
 *
 * @param {DOMStringMap} data What the Liquid block writes into the attributes of its element.
 * @param {Search} search
 * @param {Click} [click]
 */
export async function tell(data, search, click) {
  await prepare();
  const { designMode, customerPrivacy } = shopify() ?? {};
  // The merchant is not a shopper.
  if (designMode || !customerPrivacy) return;
  if (!customerPrivacy.analyticsProcessingAllowed()) {
    if (waiting.length < MAX_WAITING) waiting.push([data, search, click]);
    return;
  }
  const { text, isFiltered, ...found } = search;
  const { locale = "" } = data;
  const visit = readVisit();
  // A suggestion has no number of products, so the page with all results is a different search.
  const kind = found.total === undefined ? "suggestion" : "search";
  const name = `${kind} ${locale} ${text.trim().toLowerCase()}`;
  const events = [];
  let id = visit.searches[name];
  if (!id) {
    // The number of products is wrong for the text alone.
    if (isFiltered) return;
    id = crypto.randomUUID();
    events.push({ id, type: "search", text, locale, ...found });
  }
  if (click) events.push({ id: crypto.randomUUID(), type: "click", search: id, ...click });
  const searches = Object.entries({ ...visit.searches, [name]: id }).slice(-MAX_TEXTS);
  // This fails when the browser keeps no data. Each page would then be a new visit.
  localStorage.setItem(
    VISIT,
    JSON.stringify({
      ...{ id: visit.id, time: Date.now(), searches: Object.fromEntries(searches) },
      // The pixel tells the cart and the orders of this visit, and it does not know the market.
      country: data.country,
    }),
  );
  if (events.length > 0) await new Connection(data).tell({ session: visit.id, events });
}

document.addEventListener("visitorConsentCollected", (event) => {
  const { analyticsAllowed } = /** @type {CustomEvent} */ (event).detail;
  const actions = waiting;
  waiting = [];
  if (!analyticsAllowed) return forgetVisit();
  for (const action of actions) tell(...action).catch(console.error);
});
