// Products below the search field of the theme, while the shopper writes.
import { Connection } from "./primrow-api.js";
import { fillProduct } from "./primrow-product.js";

/** @typedef {import("./primrow-api.js").SearchResults} SearchResults */

/** Also the fields that a theme adds later. */
const FIELD = 'form[action*="/search"] input[name="q"]';
/** A fast person does not need the products for each letter. */
const PAUSE_MS = 100;
/** The list is wider than a small field, and has this distance from the edges of the screen. */
const [MIN_WIDTH, EDGE] = [320, 8];

export class PrimrowSuggestions extends HTMLElement {
  #listeners = new AbortController();
  #request = new AbortController();
  /** @type {HTMLInputElement | undefined} */
  #field;
  /** The place of the active suggestion, or -1. */
  #active = -1;
  /** The key that the list used, until the shopper releases it. */
  #used = "";

  connectedCallback() {
    const list = this.#list;
    // An old browser cannot show the list in front of the theme.
    if (!list || !("popover" in list)) return;
    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    document.addEventListener("input", this.#write, { signal });
    // The list gets a key before the theme, which can close its menu with it.
    document.addEventListener("keydown", this.#press, { signal, capture: true });
    document.addEventListener("keyup", this.#release, { signal, capture: true });
    document.addEventListener("focusout", this.#leave, { signal });
    // A click must not move the focus away from the field, because the list then closes too early.
    list.addEventListener("mousedown", (event) => event.preventDefault(), { signal });
    list.addEventListener("click", this.#click, { signal });
    addEventListener("resize", this.#place, { signal });
    addEventListener("scroll", this.#place, { signal, capture: true, passive: true });
    addEventListener("pagehide", () => this.close(), { signal });
  }

  disconnectedCallback() {
    this.close();
    this.#listeners.abort();
  }

  get #list() {
    return /** @type {HTMLElement | null} */ (this.querySelector("[role=listbox]"));
  }
  get #options() {
    return [.../** @type {NodeListOf<HTMLElement>} */ (this.querySelectorAll("[role=option]"))];
  }

  /** Shows the products for the text of a field. */
  async #ask() {
    this.#request.abort();
    const request = new AbortController();
    this.#request = request;
    const field = this.#field;
    const text = field?.value.trim();
    if (!field || !text) return this.close();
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
      this.#show(field, results);
    } catch (error) {
      if (request.signal.aborted) return;
      // The search field operates without suggestions.
      console.error(error);
      this.close();
    }
  }

  /** @param {HTMLInputElement} field @param {Pick<SearchResults, "products">} results */
  #show(field, { products }) {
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
    this.#active = -1;
    field.role = "combobox";
    field.autocomplete = "off";
    field.setAttribute("aria-autocomplete", "list");
    field.setAttribute("aria-controls", list.id);
    field.removeAttribute("aria-activedescendant");
    field.ariaExpanded = "true";
    list.showPopover();
    this.#place();
    const status = this.querySelector("[role=status]");
    if (status) status.textContent = (this.dataset.some ?? "").replace("0", `${products.length}`);
  }

  /** Closes the list, and stops a request. */
  close() {
    this.#request.abort();
    this.#active = -1;
    this.#list?.replaceChildren();
    if (this.#list?.matches(":popover-open")) this.#list.hidePopover();
    const status = this.querySelector("[role=status]");
    if (status) status.textContent = "";
    if (this.#field?.ariaExpanded) this.#field.ariaExpanded = "false";
    this.#field?.removeAttribute("aria-activedescendant");
  }

  /** The browser shows the list in front of all other parts, so the theme cannot give its place. */
  #place = () => {
    const list = this.#list;
    if (!list?.matches(":popover-open") || !this.#field) return;
    const { left, bottom, width } = this.#field.getBoundingClientRect();
    const screen = document.documentElement.clientWidth;
    const size = Math.min(Math.max(width, MIN_WIDTH), screen - 2 * EDGE);
    list.style.width = `${size}px`;
    list.style.left = `${Math.max(EDGE, Math.min(left, screen - EDGE - size))}px`;
    list.style.top = `${bottom}px`;
    list.style.maxHeight = `calc(100dvh - ${bottom + EDGE}px)`;
  };

  /** @param {Event} event */
  #write = ({ target }) => {
    if (!(target instanceof HTMLInputElement) || !target.matches(FIELD)) return;
    if (this.#field !== target) this.close();
    this.#field = target;
    // The key "Enter" must search for the new text, and not open an old suggestion.
    this.#select(-1);
    this.#ask();
  };

  /** @param {FocusEvent} event */
  #leave = ({ target }) => {
    if (target === this.#field) this.close();
  };

  /** @param {KeyboardEvent} event */
  #press = (event) => {
    // The key can also select a word of a Japanese or Chinese text.
    if (event.target !== this.#field || event.isComposing) return;
    const options = this.#options;
    const { key } = event;
    if (options.length === 0) {
      if (key === "ArrowDown" || key === "ArrowUp") this.#ask();
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      const count = options.length + 1;
      // The place after the last suggestion is the field.
      const step = key === "ArrowDown" ? 1 : -1;
      this.#select(((this.#active + 1 + step + count) % count) - 1);
    } else if (key === "Escape") {
      this.close();
    } else if (key === "Enter" && this.#active >= 0) {
      this.#open(options[this.#active]);
    } else {
      return;
    }
    // The browser removes the text with "Escape". A theme closes its menu, or opens its own suggestion.
    event.preventDefault();
    event.stopPropagation();
    this.#used = key;
  };

  /** @param {KeyboardEvent} event */
  #release = (event) => {
    if (event.key !== this.#used) return;
    event.stopPropagation();
    this.#used = "";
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
    if (!(event.target instanceof Element)) return;
    // The browser follows a link, also into a new tab.
    if (event.target.closest("a")) return;
    const option = event.target.closest("[role=option]");
    if (option) this.#open(option);
  };

  /** @param {Element | undefined} option */
  #open(option) {
    const link = option?.querySelector("a");
    const form = this.#field?.form;
    this.close();
    if (link) location.assign(link.href);
    else form?.requestSubmit();
  }
}

// A theme can define its own element before this one.
if (!customElements.get("primrow-suggestions")) {
  customElements.define("primrow-suggestions", PrimrowSuggestions);
}
