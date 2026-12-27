// The products of a search or a collection. The Liquid block "results" gives the texts and the parts.
import { Connection } from "./primrow-api.js";

/** @typedef {import("../../../packages/sdk/src/index.ts").Product} Product */
/** @typedef {import("./primrow-api.js").SearchResults} SearchResults */

/** Primrow gives the first 10,000 products of a list, and no page after them. */
const MAX_PRODUCTS = 10_000;
const WIDTHS = [200, 400, 600, 900];
/** The shopper sees these immediately, so the browser must not wait to load them. */
const FIRST_IMAGES = 4;

/** @param {string} address @param {number} width */
function resize(address, width) {
  const url = new URL(address);
  url.searchParams.set("width", String(width));
  return url.href;
}

export class PrimrowResults extends HTMLElement {
  #request = new AbortController();
  /** The address of the products on the page. */
  #shown = "";
  #isReady = false;

  connectedCallback() {
    // The block did it already, but not when the theme editor adds the element.
    if (this.dataset.url && this.dataset.state !== "shop") this.dataset.state = "loading";
    if (this.dataset.state !== "loading") return;
    if (!this.#isReady) {
      this.#isReady = true;
      this.piece("sort")?.addEventListener("change", this.#sort);
      this.piece("pages")?.addEventListener("click", this.#turn);
    }
    addEventListener("popstate", this.#return);
    this.show(location.href);
  }

  disconnectedCallback() {
    removeEventListener("popstate", this.#return);
    this.#request.abort();
  }

  /**
   * One part of the block. The merchant can remove it.
   *
   * @param {string} name
   * @returns {HTMLElement | null}
   */
  piece(name) {
    return this.querySelector(`[data-part="${name}"]`);
  }

  /**
   * Shows the products for an address of the storefront. Gives false when Primrow does not answer,
   * or when a newer call replaced this one.
   *
   * @param {string} address
   */
  async show(address) {
    this.#request.abort();
    const request = new AbortController();
    this.#request = request;
    const { searchParams, pathname, search } = new URL(address);
    const { collection, limit = "24" } = this.dataset;
    /** @type {[string, string][]} */
    const parameters = [["limit", limit]];
    // An address can also have other names, such as "utm_source".
    for (const [name, value] of searchParams) {
      const isKnown = name === "sort" || name === "page" || name.startsWith("filter.");
      if (value && (isKnown || (name === "q" && !collection))) parameters.push([name, value]);
    }
    const path = collection ? `collections/${encodeURIComponent(collection)}/products` : "search";
    this.setAttribute("aria-busy", "true");
    // The shopper must not wait for a server that does not answer.
    const timer = setTimeout(() => request.abort(), Number(this.dataset.timeout));
    try {
      const results = await new Connection(this.dataset).ask(path, parameters, request.signal);
      // The block also has a time limit, and the shopper can see the products of Shopify now.
      if (this.#request !== request || this.dataset.state === "shop") return false;
      if (results.redirect) {
        location.replace(results.redirect);
        return true;
      }
      this.#shown = pathname + search;
      this.render(results, new URL(address));
      this.dataset.state = "ready";
      this.dispatchEvent(new CustomEvent("primrow:results", { bubbles: true, detail: results }));
      return true;
    } catch (error) {
      if (this.#request !== request) return false;
      console.error(error);
      // The first products come from Shopify. Later, a new page of the storefront gives them.
      if (this.dataset.state === "loading") this.dataset.state = "shop";
      else location.assign(address);
      return false;
    } finally {
      clearTimeout(timer);
      if (this.#request === request) this.removeAttribute("aria-busy");
    }
  }

  /** @param {SearchResults} results @param {URL} address */
  render({ products, total, page, partial }, address) {
    const status = this.piece("status");
    if (status) {
      const { some = "", none = "" } = status.dataset;
      status.textContent = total > 0 ? some.replace("0", String(total)) : none;
    }
    const partialText = this.piece("partial");
    if (partialText) partialText.hidden = !partial;
    const sort = this.piece("sort");
    if (sort instanceof HTMLSelectElement) sort.value = address.searchParams.get("sort") ?? "";

    this.piece("products")?.replaceChildren(...products.map((one, at) => this.card(one, at)));

    const last = Math.ceil(Math.min(total, MAX_PRODUCTS) / Number(this.dataset.limit));
    for (const [name, number] of /** @type {const} */ ([
      ["previous", page - 1],
      ["next", page + 1],
    ])) {
      const link = this.piece(name);
      if (!(link instanceof HTMLAnchorElement)) continue;
      link.hidden = number < 1 || number > last;
      const target = new URL(address);
      if (number > 1) target.searchParams.set("page", String(number));
      else target.searchParams.delete("page");
      link.href = target.href;
    }
  }

  /**
   * Makes the element of one product from the template. A theme can have its own template with the ID
   * "primrow-card".
   *
   * @param {Product} product
   * @param {number} at
   */
  card(product, at) {
    const own = document.getElementById("primrow-card") ?? this.piece("card");
    if (!(own instanceof HTMLTemplateElement)) return "";
    const card = /** @type {DocumentFragment} */ (own.content.cloneNode(true));
    const { title, handle, image, price, available, vendor = "" } = product;
    const money = price && this.#money(price.currency);
    /**
     * A text goes into its element, `true` keeps the text of the element, and an element without a
     * value goes away.
     *
     * @type {Record<string, string | boolean | undefined>}
     */
    const values = {
      title,
      vendor,
      from: price && price.min !== price.max,
      price: money?.format(Number(price?.min)),
      compareAt: price?.compareAt && money?.format(Number(price.compareAt)),
      soldOut: !available,
    };
    for (const element of card.querySelectorAll("[data-field]")) {
      const name = element.getAttribute("data-field") ?? "";
      const value = values[name];
      if (element instanceof HTMLAnchorElement && name === "link") {
        element.href = `${(this.dataset.root ?? "").replace(/\/$/, "")}/products/${handle}`;
      } else if (element instanceof HTMLImageElement && image) {
        this.#fillImage(element, image, at);
      } else if (typeof value === "string" && value) {
        element.textContent = value;
      } else if (!value) {
        element.remove();
      }
    }
    return card;
  }

  /** @param {HTMLImageElement} element @param {NonNullable<Product["image"]>} image @param {number} at */
  #fillImage(element, { url, alt = "" }, at) {
    element.alt = alt;
    element.loading = at < FIRST_IMAGES ? "eager" : "lazy";
    element.srcset = WIDTHS.map((width) => `${resize(url, width)} ${width}w`).join(", ");
    element.src = resize(url, 600);
  }

  /** @param {string} currency */
  #money(currency) {
    const { locale = "en", country } = this.dataset;
    const region = new Intl.Locale(locale, country ? { region: country } : {});
    return new Intl.NumberFormat(region, { style: "currency", currency });
  }

  /** @param {string} address */
  async #go(address) {
    history.pushState(null, "", address);
    return this.show(address);
  }

  #sort = () => {
    const sort = this.piece("sort");
    if (!(sort instanceof HTMLSelectElement)) return;
    const address = new URL(location.href);
    address.searchParams.delete("page");
    if (sort.value) address.searchParams.set("sort", sort.value);
    else address.searchParams.delete("sort");
    this.#go(address.href);
  };

  /** @param {MouseEvent} event */
  #turn = async (event) => {
    const link = event.target instanceof Element && event.target.closest("a");
    // The browser opens a new tab for these.
    const isSpecial = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
    if (!link || isSpecial) return;
    event.preventDefault();
    if (!(await this.#go(link.href))) return;
    this.scrollIntoView();
    this.piece("status")?.focus({ preventScroll: true });
  };

  #return = () => {
    // The part after "#" can also change.
    if (location.pathname + location.search !== this.#shown) this.show(location.href);
  };
}

// A theme can define its own element before this one.
if (!customElements.get("primrow-results")) {
  customElements.define("primrow-results", PrimrowResults);
}
