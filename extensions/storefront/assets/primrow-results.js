// The products of a search or a collection. The Liquid block "results" gives the texts and the parts.
import { Connection } from "./primrow-api.js";
import { applyFilter, forgetText, isNumber, keepText, renderFilters } from "./primrow-filters.js";

/** @typedef {import("../../../packages/sdk/src/index.ts").Product} Product */
/** @typedef {import("./primrow-api.js").SearchResults} SearchResults */

/** Primrow gives the first 10,000 products of a list, and no page after them. */
const MAX_PRODUCTS = 10_000;
const WIDTHS = [200, 400, 600, 900];
/** The shopper sees these immediately, so the browser must not wait to load them. */
const FIRST_IMAGES = 4;
/** After this time, a click on a link did not leave the page. The link was for a file, for example. */
const LEAVE_MS = 5000;

/** @param {string} address @param {number} width */
function resize(address, width) {
  const url = new URL(address);
  url.searchParams.set("width", String(width));
  return url.href;
}

/** The address without the part after "#", because that part does not change the products. */
const here = () => location.pathname + location.search;

/** The searches that had a redirect in the last seconds. */
const TRAIL = "primrow:redirects";
const TRAIL_MS = 10_000;

/** @returns {[string, number][]} */
function readTrail() {
  try {
    /** @type {[string, number][]} */
    const all = JSON.parse(sessionStorage.getItem(TRAIL) ?? "[]");
    return all.filter(([, time]) => Math.abs(Date.now() - time) < TRAIL_MS);
  } catch {
    // A different script can use the same name.
    return [];
  }
}

/**
 * Tells if a redirect from one search to a different one has no end.
 *
 * @param {URL} target
 * @param {URL} search The address of this page.
 */
function isEndless(target, search) {
  if (target.origin !== search.origin || target.pathname !== search.pathname) return false;
  const [to, from] = [target, search].map((one) => one.searchParams.get("q"));
  const trail = readTrail();
  trail.push([from ?? "", Date.now()]);
  try {
    sessionStorage.setItem(TRAIL, JSON.stringify(trail));
    return trail.some(([one]) => one === to);
  } catch {
    // A browser that keeps no data cannot find a circle, so the shopper sees the products.
    return true;
  }
}

export class PrimrowResults extends HTMLElement {
  #request = new AbortController();
  /** The address of the products of Shopify in this element. */
  #page = "";
  /** The address that the shopper wants to see. */
  #wanted = "";

  connectedCallback() {
    if (!this.dataset.url) return;
    if (!this.#page) {
      this.#page = here();
      this.#wanted = this.#page;
      this.piece("sort")?.addEventListener("change", this.#sort);
      this.piece("pages")?.addEventListener("click", this.#turn);
      const filters = this.piece("filters");
      filters?.addEventListener("input", keepText);
      filters?.addEventListener("change", ({ target }) => this.#filter(target, false));
      filters?.addEventListener("focusout", this.#leave);
      filters?.addEventListener("mousedown", this.#hold);
      filters?.addEventListener("keydown", ({ key, target }) => {
        if (key === "Enter" && isNumber(target)) this.#filter(target, true);
      });
      // The key "Enter" gives this event too. Each change is already in the address.
      filters?.addEventListener("submit", (event) => event.preventDefault());
      filters?.addEventListener("click", this.#clear);
    }
    addEventListener("popstate", this.#return);
    // The script can come after the time limit of the block.
    if (this.dataset.state === "shop") return;
    // The block did it already, but not when the theme editor adds the element.
    this.dataset.state = "loading";
    this.show(location.href);
  }

  disconnectedCallback() {
    removeEventListener("popstate", this.#return);
    this.#request.abort();
    // An element that is not on the page must not load the page again.
    this.#request = new AbortController();
    this.removeAttribute("aria-busy");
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
    const { signal } = request;
    const url = new URL(address);
    url.hash = "";
    this.#wanted = url.pathname + url.search;
    const { collection, limit = "24" } = this.dataset;
    /** @type {[string, string][]} */
    const parameters = [["limit", limit]];
    // An address can also have other names, such as "utm_source".
    for (const [name, value] of url.searchParams) {
      const isKnown = name === "sort" || name === "page" || name.startsWith("filter.");
      if (value && (isKnown || (name === "q" && !collection))) parameters.push([name, value]);
    }
    // Each count makes the search slower.
    if (this.piece("filters")) parameters.push(["count", "store"]);
    const path = collection ? `collections/${encodeURIComponent(collection)}/products` : "search";
    this.setAttribute("aria-busy", "true");
    // The shopper must not wait for a server that does not answer.
    const timer = setTimeout(() => request.abort(), Number(this.dataset.timeout));
    let isLeaving = false;
    addEventListener("beforeunload", () => (isLeaving = true), { signal });
    try {
      const results = await new Connection(this.dataset).ask(path, parameters, signal);
      // The block also has a time limit, and the shopper can see the products of Shopify now.
      if (this.dataset.state === "shop") return this.#useShopify();
      const target = results.redirect && this.#translate(results.redirect);
      if (target && !isEndless(target, url)) {
        location.replace(target);
        return false;
      }
      this.render(results, url);
      this.dataset.state = "ready";
      this.dispatchEvent(new CustomEvent("primrow:results", { bubbles: true, detail: results }));
      return true;
    } catch (error) {
      if (this.#request !== request) return false;
      console.error(error);
      // The shopper selected a different page. To load this page again would cancel that click.
      if (isLeaving && this.#wanted !== this.#page) {
        setTimeout(() => this.#request === request && this.#useShopify(), LEAVE_MS);
        return false;
      }
      return this.#useShopify();
    } finally {
      clearTimeout(timer);
      // This also removes the listener.
      request.abort();
      if (this.#request === request) this.removeAttribute("aria-busy");
    }
  }

  /** Shows the products of Shopify. For a different address, only a new page contains them. */
  #useShopify() {
    if (this.#wanted === this.#page) this.dataset.state = "shop";
    else location.reload();
    return false;
  }

  /** @param {SearchResults} results @param {URL} address */
  render({ products, total, page, partial, filters = [] }, address) {
    const status = this.piece("status");
    if (status) {
      const { some = "", none = "" } = status.dataset;
      status.textContent = total > 0 ? some.replace("0", String(total)) : none;
    }
    const partialText = this.piece("partial");
    if (partialText) partialText.hidden = !partial;
    const sort = this.piece("sort");
    if (sort instanceof HTMLSelectElement) sort.value = address.searchParams.get("sort") ?? "";

    const filterPart = this.piece("filters");
    if (filterPart) renderFilters(filterPart, filters, address);

    this.piece("products")?.replaceChildren(...products.map((one, at) => this.card(one, at)));

    const limit = Number(this.dataset.limit);
    const last = Math.min(Math.ceil(total / limit), Math.floor(MAX_PRODUCTS / limit));
    for (const [name, number] of /** @type {const} */ ([
      // An old link can go to a page after the last one.
      ["previous", Math.min(page - 1, last)],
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
    const own = document.querySelector("template#primrow-card") ?? this.piece("card");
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
        element.href = this.#translate(`/products/${handle}`).href;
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

  /**
   * The address of a page in the language of the shopper. An address of a different website, or one
   * that has a language, stays the same.
   *
   * @param {string} address
   */
  #translate(address) {
    const root = (this.dataset.root ?? "").replace(/\/$/, "");
    const isPath = /^\/(?!\/)/.test(address);
    const hasRoot = address.startsWith(root) && /^([/?#]|$)/.test(address.slice(root.length));
    const hasLanguage = hasRoot || /^\/[a-z]{2}(-[a-z]{2})?([/?#]|$)/i.test(address);
    return new URL(isPath && !hasLanguage ? root + address : address, location.href);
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
    const address = new URL(here(), location.href);
    address.searchParams.delete("page");
    if (sort.value) address.searchParams.set("sort", sort.value);
    else address.searchParams.delete("sort");
    this.#go(address.href);
  };

  /** @param {EventTarget | null} target @param {boolean} isReady */
  async #filter(target, isReady) {
    // A browser also sends the events when a theme removes the block, and only then removes it.
    await null;
    if (!this.isConnected || !(target instanceof HTMLInputElement)) return;
    const address = new URL(here(), location.href);
    if (applyFilter(target, address, isReady)) this.#go(address.href);
  }

  /** The shopper leaves the two fields of a range. @param {FocusEvent} event */
  #leave = ({ target, relatedTarget }) => {
    if (!isNumber(target)) return;
    const isInside =
      relatedTarget instanceof Node && target.closest("fieldset")?.contains(relatedTarget);
    if (!isInside) this.#filter(target, true);
  };

  /** A click on the name of a field must not remove the focus for a moment. @param {MouseEvent} event */
  #hold = (event) => {
    const { target } = event;
    if (
      target instanceof Element &&
      target.closest("label") &&
      !(target instanceof HTMLInputElement)
    )
      event.preventDefault();
  };

  /** @param {MouseEvent} event */
  async #follow(event) {
    const link = event.target instanceof Element && event.target.closest("a");
    // The browser opens a new tab for these.
    const isSpecial = event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
    if (!link || isSpecial) return false;
    event.preventDefault();
    // A new list is on its way, and the link is for a page of the old one.
    if (this.piece("pages")?.contains(link) && this.hasAttribute("aria-busy")) return false;
    // A wrong number is only in its field.
    forgetText();
    if (!(await this.#go(link.href))) return false;
    // The link can be away now.
    this.piece("status")?.focus({ preventScroll: true });
    return true;
  }

  /** @param {MouseEvent} event */
  #turn = async (event) => {
    if (await this.#follow(event)) this.scrollIntoView();
  };

  /** @param {MouseEvent} event */
  #clear = (event) => this.#follow(event);

  #return = () => {
    if (here() === this.#wanted) return;
    this.#wanted = here();
    forgetText();
    if (this.dataset.state === "shop") this.#useShopify();
    else this.show(location.href);
  };
}

// A theme can define its own element before this one.
if (!customElements.get("primrow-results")) {
  customElements.define("primrow-results", PrimrowResults);
}
