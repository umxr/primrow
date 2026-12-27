// The requests to Primrow, for all components of the storefront.

/** @typedef {import("../../../packages/sdk/src/index.ts").SearchResults} SearchResults */
/**
 * A search of the shopper. A suggestion has no `total`.
 *
 * @typedef {{ text: string, isFiltered?: boolean, total?: number, partial?: boolean | undefined }} Search
 */
/**
 * The product that the shopper opened, and its place on all pages. The first product has 1.
 *
 * @typedef {{ product: string, position: number }} Click
 */

/** What the Liquid block writes into the attributes of its element. */
export class Connection {
  /** @param {DOMStringMap} data */
  constructor({ url = "", key = "", country = "", locale = "" }) {
    this.url = url.replace(/\/+$/, "");
    this.common = { key, country, locale };
  }

  /**
   * The key is in the address, because a browser sends two requests for each search with a header.
   *
   * @param {string} path
   * @param {[string, string][]} parameters
   * @param {AbortSignal} signal
   * @returns {Promise<SearchResults>}
   */
  async ask(path, parameters, signal) {
    const query = new URLSearchParams([...Object.entries(this.common), ...parameters]);
    const response = await fetch(`${this.url}/v1/${path}?${query}`, { signal });
    if (!response.ok) throw new Error(`Primrow gave the status ${response.status}`);
    return response.json();
  }

  /**
   * The browser completes this request also when the shopper leaves the page. It asks for no
   * permission first, because the body has the content type of a text.
   *
   * @param {{ session: string, events: object[] }} visit
   */
  async tell(visit) {
    const { key, country } = this.common;
    await fetch(`${this.url}/v1/events?${new URLSearchParams({ key })}`, {
      method: "POST",
      body: JSON.stringify({ consent: true, country, ...visit }),
      keepalive: true,
    });
  }
}

/** The name of the visit in the local storage. */
export const VISIT = "primrow:session";

/**
 * An extension of the browser can block this script, and the products must not need it.
 *
 * @type {Promise<typeof import("./primrow-events.js")> | undefined}
 */
let events;
const loadEvents = () => (events ??= import("./primrow-events.js"));

/** Loads all that `tell` needs, because the page has no time for it after a click. */
export const prepareEvents = () =>
  loadEvents()
    .then((script) => script.prepare())
    .catch(console.error);

// The shopper can take the consent back on a page without a search.
document.addEventListener("visitorConsentCollected", prepareEvents);
try {
  // It can be old, or without the consent now.
  if (localStorage.getItem(VISIT)) prepareEvents();
} catch {
  // The browser forbids the access.
}

/** @param {Parameters<typeof import("./primrow-events.js").tell>} action */
export const tell = (...action) =>
  loadEvents()
    .then((script) => script.tell(...action))
    .catch(console.error);
