// The products of a search or a collection. The Liquid block "results" gives the texts and the parts.
import { Connection, tell } from "./primrow-api.js";
import { applyFilter, forgetText, isNumber, keepText, renderFilters } from "./primrow-filters.js";
import { fillProduct, toMoney, translate } from "./primrow-product.js";

/** @typedef {import("../../../packages/sdk/src/index.ts").Product} Product */
/** @typedef {import("./primrow-api.js").SearchResults} SearchResults */
/** @typedef {import("./primrow-api.js").Search} Search */
/** @typedef {import("./primrow-api.js").Click} Click */
/** @typedef {import("./primrow-events.js").Shopify} Shopify */

/** Primrow gives the first 10,000 products of a list, and no page after them. */
const MAX_PRODUCTS = 10_000;
/** After this time, a click on a link did not leave the page. The link was for a file, for example. */
const LEAVE_MS = 5000;

/** The address without the part after "#", because that part does not change the products. */
const here = () => location.pathname + location.search;

/**
 * Tells if all shoppers can see this page. The app then tells the merchant that Primrow is live. A page
 * in the theme editor, or with a theme that nobody published, is only for the merchant.
 */
function isLive() {
  const { Shopify } = /** @type {{ Shopify?: Shopify }} */ (window);
  if (!Shopify || Shopify.designMode || Shopify.visualPreviewMode) return false;
  return (Shopify.theme?.role ?? "main") === "main";
}

/** The card of a theme can also have other links. */
const PRODUCT_LINK = "a[data-field=link]";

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
  /**
   * The search with the products on the page. A collection has none.
   *
   * @type {Search | undefined}
   */
  #search;
  /**
   * The format of the last price. A list without products has none, but its filters stay.
   *
   * @type {Intl.NumberFormat | undefined}
   */
  #money;
  /** @type {WeakMap<Element, Click>} */
  #clicks = new WeakMap();

  connectedCallback() {
    if (!this.dataset.url) return;
    if (!this.#page) {
      this.#page = here();
      this.#wanted = this.#page;
      this.piece("sort")?.addEventListener("change", this.#sort);
      this.piece("pages")?.addEventListener("click", this.#turn);
      // The middle button of a mouse gives a different event.
      for (const type of ["click", "auxclick"]) {
        this.piece("products")?.addEventListener(type, this.#tellClick);
      }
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
    if (isLive()) parameters.push(["live", "true"]);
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
      const target = results.redirect && translate(results.redirect, this.dataset);
      if (target && !isEndless(target, url)) {
        location.replace(target);
        return false;
      }
      this.render(results, url);
      this.dataset.state = "ready";
      this.dispatchEvent(new CustomEvent("primrow:results", { bubbles: true, detail: results }));
      if (this.#search) tell(this.dataset, this.#search);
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
    const currency = products.find(({ price }) => price)?.price?.currency;
    if (currency) this.#money = toMoney(currency, this.dataset);
    if (filterPart) renderFilters(filterPart, filters, address, this.#money);

    const text = address.searchParams.get("q");
    const isFiltered = [...address.searchParams].some(
      ([name, value]) => value && name.startsWith("filter."),
    );
    this.#search =
      text && !this.dataset.collection ? { text, isFiltered, total, partial } : undefined;
    const limit = Number(this.dataset.limit);
    const cards = products.map((product, at) => {
      const card = this.card(product, at);
      const click = { product: product.id, position: (page - 1) * limit + at + 1 };
      if (card) for (const element of card.children) this.#clicks.set(element, click);
      return card;
    });
    this.piece("products")?.replaceChildren(...cards);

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
    fillProduct(card, product, this.dataset, at);
    return card;
  }

  /** @param {Event} event */
  #tellClick = (event) => {
    const { target, button, detail } = /** @type {MouseEvent} */ (event);
    // The right button opens a menu. The second click of two is not a new action.
    if (button > 1 || detail > 1 || !(target instanceof Element) || !target.closest(PRODUCT_LINK))
      return;
    const card = target.closest('[data-part="products"] > *');
    const click = card && this.#clicks.get(card);
    if (click && this.#search) tell(this.dataset, this.#search, click);
  };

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
