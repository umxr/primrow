// The requests to Primrow, for all components of the storefront.

/** @typedef {import("../../../packages/sdk/src/index.ts").SearchResults} SearchResults */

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
}
