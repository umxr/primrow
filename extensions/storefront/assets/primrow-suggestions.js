// Products below the search field of the theme, while the shopper writes.
import { Connection, prepareEvents, tell } from "./primrow-api.js";
import { fillProduct } from "./primrow-product.js";

/** @typedef {import("./primrow-api.js").SearchResults} SearchResults */

/** A fast person does not need the products for each letter. */
const PAUSE_MS = 100;
/** The click of a finger can come some time after its end. */
const CLICK_MS = 300;
/** The list is wider than a small field, and has this distance from the edges of the screen. */
const [MIN_WIDTH, EDGE] = [320, 8];
/** With less space below the field, the list can be above it. */
const MIN_HEIGHT = 240;
/** Safari ends a Japanese or Chinese word before it sends the key, and only this old code tells it. */
const IME_KEY = 229;

/** @param {EventTarget | null} target @returns {target is HTMLInputElement} */
function isSearch(target) {
  if (!(target instanceof HTMLInputElement) || target.name !== "q") return false;
  return target.form?.getAttribute("action")?.includes("/search") ?? false;
}

/** The theme does not get this event, and the browser does not act on it. @param {Event} event */
function keep(event) {
  event.preventDefault();
  event.stopPropagation();
}

export class PrimrowSuggestions extends HTMLElement {
  #listeners = new AbortController();
  #request = new AbortController();
  /** @type {HTMLInputElement | undefined} */
  #field;
  /** The place of the active suggestion, or -1. */
  #active = -1;
  /**
   * The keys that the list used, until the shopper releases them.
   *
   * @type {Set<string>}
   */
  #used = new Set();
  /** Ends after a press on the list, because a new list would remove the product of the click. */
  #pressed = Promise.resolve();
  /**
   * The text and the products of the list.
   *
   * @type {{ text: string, products: { id: string }[] }}
   */
  #shown = { text: "", products: [] };
  /** The shopper closed the list with "Escape". */
  #isHidden = false;
  /**
   * The list and its status text. They are not always in this element.
   *
   * @type {HTMLElement | null}
   */
  #box = null;

  connectedCallback() {
    this.#box ??= this.querySelector(".primrow-suggestions");
    const list = this.#list;
    // An old browser cannot show the list in front of the theme.
    if (!list || !("popover" in list)) return;
    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    // The listeners are not on a field, because a theme can add one later.
    addEventListener("input", this.#write, { signal });
    // The list gets a key before the theme, which can close its menu with it.
    addEventListener("keydown", this.#press, { signal, capture: true });
    addEventListener("keyup", this.#release, { signal, capture: true });
    addEventListener("focusout", this.#leave, { signal });
    // A click must not move the focus away from the field, because the list then closes too early.
    list.addEventListener("mousedown", (event) => event.preventDefault(), { signal });
    list.addEventListener("pointerdown", this.#hold, { signal });
    list.addEventListener("click", this.#click, { signal });
    // The middle button of a mouse opens a link in a new tab.
    list.addEventListener("auxclick", this.#click, { signal });
    addEventListener("resize", this.#place, { signal });
    addEventListener("scroll", this.#place, { signal, capture: true, passive: true });
    addEventListener("pagehide", () => this.close(), { signal });
  }

  disconnectedCallback() {
    this.close();
    this.#listeners.abort();
    if (this.#box) this.append(this.#box);
  }

  get #list() {
    return /** @type {HTMLElement | null} */ (this.#box?.querySelector("[role=listbox]") ?? null);
  }
  /** Empty while the shopper does not see the list. A theme can remove it with its dialog. */
  get #options() {
    const list = this.#list;
    if (!list?.matches(":popover-open")) return [];
    return [.../** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll("li"))];
  }

  /** @param {string} text */
  #tell(text) {
    const status = this.#box?.querySelector("[role=status]");
    if (status) status.textContent = text;
  }

  /** Tells if the target is a field for a search, and uses it from now on. @param {EventTarget | null} target */
  #use(target) {
    if (!isSearch(target)) return false;
    if (this.#field !== target) this.close();
    this.#field = target;
    return true;
  }

  /** Shows the products for the text of a field. */
  async #ask() {
    const field = this.#field;
    const text = field?.value.trim();
    if (!field || !text) return this.close();
    // While a modal dialog is open, the browser ignores all elements that are not in it.
    const place = field.closest("dialog") ?? this;
    if (this.#box && this.#box.parentNode !== place) {
      this.close();
      place.append(this.#box);
    }
    this.#request.abort();
    const request = new AbortController();
    this.#request = request;
    try {
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      if (request.signal.aborted) return;
      /** @type {[string, string][]} */
      const parameters = [
        ["q", text],
        ["limit", this.dataset.limit ?? "6"],
      ];
      const results = await new Connection(this.dataset).ask(
        "autocomplete",
        parameters,
        request.signal,
      );
      await this.#waitForClick();
      if (!request.signal.aborted) this.#show(field, text, results);
    } catch (error) {
      await this.#waitForClick();
      if (request.signal.aborted) return;
      // The search field operates without suggestions.
      console.error(error);
      this.close();
    }
  }

  /**
   * @param {HTMLInputElement} field
   * @param {string} text
   * @param {Pick<SearchResults, "products">} results
   */
  #show(field, text, { products }) {
    const list = this.#list;
    const template = this.querySelector("template");
    if (!list || !template || products.length === 0) return this.close();
    const all = [...products, undefined].map((product, at) => {
      const option = document.createElement("li");
      option.id = `${list.id}-${at}`;
      option.role = "option";
      option.ariaSelected = "false";
      if (product) {
        const card = /** @type {DocumentFragment} */ (template.content.cloneNode(true));
        fillProduct(card, product, this.dataset, at);
        option.append(card);
      } else {
        option.textContent = this.dataset.all ?? "";
      }
      return option;
    });
    list.replaceChildren(...all);
    this.#shown = { text, products };
    this.#active = -1;
    field.role = "combobox";
    field.autocomplete = "off";
    field.setAttribute("aria-autocomplete", "list");
    field.setAttribute("aria-controls", list.id);
    field.removeAttribute("aria-activedescendant");
    field.ariaExpanded = "true";
    list.showPopover();
    this.#place();
    this.#tell((this.dataset.some ?? "").replace("0", `${products.length}`));
  }

  /** Closes the list, and stops a request. */
  close() {
    this.#request.abort();
    this.#active = -1;
    this.#list?.replaceChildren();
    if (this.#list?.matches(":popover-open")) this.#list.hidePopover();
    this.#tell("");
    if (this.#field?.ariaExpanded) this.#field.ariaExpanded = "false";
    this.#field?.removeAttribute("aria-activedescendant");
  }

  /** The browser shows the list in front of all other parts, so the theme cannot give its place. */
  #place = () => {
    const list = this.#list;
    if (!list?.matches(":popover-open") || !this.#field) return;
    const { left, top, bottom, width } = this.#field.getBoundingClientRect();
    const { clientWidth: screen, clientHeight: height } = document.documentElement;
    const size = Math.min(Math.max(width, MIN_WIDTH), screen - 2 * EDGE);
    list.style.width = `${size}px`;
    list.style.left = `${Math.max(EDGE, Math.min(left, screen - EDGE - size))}px`;
    const isAbove = height - bottom < MIN_HEIGHT && top > height - bottom;
    list.style.top = isAbove ? "auto" : `${bottom}px`;
    list.style.bottom = isAbove ? `${height - top}px` : "auto";
    list.style.maxHeight = `${(isAbove ? top : height - bottom) - EDGE}px`;
  };

  /** @param {Event} event */
  #write = ({ target }) => {
    if (!this.#use(target)) return;
    this.#isHidden = false;
    // This needs some time, and the shopper can open a product soon.
    prepareEvents();
    // A new text is newer than each press.
    this.#pressed = Promise.resolve();
    // The key "Enter" must search for the new text, and not open an old suggestion.
    this.#select(-1);
    this.#ask();
  };

  /** @param {FocusEvent} event */
  #leave = ({ target }) => {
    if (target === this.#field) this.close();
  };

  /** A second press can come during the wait for the first one, and must also keep its product. */
  async #waitForClick() {
    let press;
    while (press !== this.#pressed) {
      press = this.#pressed;
      await press;
    }
  }

  #hold = () => {
    this.#pressed = new Promise((resolve) => {
      const listeners = new AbortController();
      /** @param {Event} event */
      const end = ({ type }) => {
        listeners.abort();
        // The click comes after "pointerup", and not after the other events.
        setTimeout(resolve, type === "pointerup" ? CLICK_MS : 0);
      };
      // With the menu of the browser, the page possibly does not get the end of the press.
      for (const type of ["pointerup", "pointercancel", "contextmenu"]) {
        addEventListener(type, end, { signal: listeners.signal, capture: true });
      }
    });
  };

  /** @param {KeyboardEvent} event */
  #press = (event) => {
    // The key can also select a word of a Japanese or Chinese text.
    if (event.isComposing || event.keyCode === IME_KEY || !this.#use(event.target)) return;
    const { key } = event;
    // The shopper goes to a different part. The theme possibly uses this key for its own suggestions, so
    // the shopper must see them again.
    if (key === "Tab") return this.close();
    const isForTab = event.ctrlKey || event.metaKey;
    if (key !== "Enter" && (isForTab || event.shiftKey || event.altKey)) return;
    const isArrow = key === "ArrowDown" || key === "ArrowUp";
    if (!event.repeat) this.#used.delete(key);
    // The shopper holds a key that closed the list.
    else if (this.#used.has(key) && !isArrow) return keep(event);
    const options = this.#options;
    if (options.length === 0) {
      // The answer must not open the list after this key.
      if (key === "Escape") this.#request.abort();
      if (!isArrow) return;
      this.#ask();
      // The suggestions of the theme can be there while Primrow has none.
      if (!this.#isHidden) return;
    } else if (isArrow) {
      const count = options.length + 1;
      // The place after the last suggestion is the field.
      const step = key === "ArrowDown" ? 1 : -1;
      this.#select(((this.#active + 1 + step + count) % count) - 1);
    } else if (key === "Escape") {
      this.close();
      this.#isHidden = true;
    } else if (key === "Enter") {
      // Without an active suggestion, this shows all results. Horizon opens the product of its own list,
      // which the shopper does not see.
      this.#open(options[this.#active], isForTab);
    } else {
      return;
    }
    // The browser removes the text with "Escape". A theme closes its menu, or opens its own suggestion.
    keep(event);
    this.#used.add(key);
  };

  /** @param {KeyboardEvent} event */
  #release = (event) => {
    if (this.#used.delete(event.key)) event.stopPropagation();
  };

  /** @param {number} at */
  #select(at) {
    this.#active = at;
    const options = this.#options;
    for (const [index, option] of options.entries()) option.ariaSelected = String(index === at);
    const option = options[at];
    option?.scrollIntoView({ block: "nearest" });
    if (option) this.#field?.setAttribute("aria-activedescendant", option.id);
    else this.#field?.removeAttribute("aria-activedescendant");
  }

  /** @param {MouseEvent} event */
  #click = (event) => {
    if (!(event.target instanceof Element) || event.button > 1) return;
    const option = event.target.closest("[role=option]");
    // The browser follows a link, also into a new tab.
    if (event.target.closest("a")) {
      // The second click of two is not a new action.
      if (event.detail < 2) this.#tellClick(option);
    } else if (option && event.button === 0) this.#open(option);
  };

  /** @param {Element | null | undefined} option */
  #tellClick(option) {
    const { text, products } = this.#shown;
    const at = this.#options.indexOf(/** @type {HTMLElement} */ (option));
    const product = products[at];
    if (product) tell(this.dataset, { text }, { product: product.id, position: at + 1 });
  }

  /** @param {Element | undefined} option */
  #open(option, isForTab = false) {
    const link = option?.querySelector("a");
    const form = this.#field?.form;
    this.#tellClick(option);
    if (link && isForTab) return void open(link.href, "_blank", "noopener");
    this.close();
    if (link) location.assign(link.href);
    else form?.requestSubmit();
  }
}

// A theme can define its own element before this one.
if (!customElements.get("primrow-suggestions")) {
  customElements.define("primrow-suggestions", PrimrowSuggestions);
}
