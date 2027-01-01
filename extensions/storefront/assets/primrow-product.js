// One product, for all components of the storefront.

/** @typedef {import("../../../packages/sdk/src/index.ts").Product} Product */

const WIDTHS = [200, 400, 600, 900];
/** The shopper sees these immediately, so the browser must not wait to load them. */
const FIRST_IMAGES = 4;

/** @param {string} address @param {number} width */
function resize(address, width) {
  const url = new URL(address);
  url.searchParams.set("width", String(width));
  return url.href;
}

/** @param {HTMLImageElement} element @param {NonNullable<Product["image"]>} image @param {number} at */
function fillImage(element, { url, alt = "" }, at) {
  element.alt = alt;
  element.loading = at < FIRST_IMAGES ? "eager" : "lazy";
  element.srcset = WIDTHS.map((width) => `${resize(url, width)} ${width}w`).join(", ");
  element.src = resize(url, 600);
}

/** @param {string} currency @param {DOMStringMap} data */
export function toMoney(currency, { locale = "en", country }) {
  const region = new Intl.Locale(locale, country ? { region: country } : {});
  return new Intl.NumberFormat(region, { style: "currency", currency });
}

/**
 * The address of a page in the language of the shopper. An address of a different website, or one
 * that has a language, stays the same.
 *
 * @param {string} address
 * @param {DOMStringMap} data
 */
export function translate(address, data) {
  const root = (data.root ?? "").replace(/\/$/, "");
  const isPath = /^\/(?!\/)/.test(address);
  const hasRoot = address.startsWith(root) && /^([/?#]|$)/.test(address.slice(root.length));
  const hasLanguage = hasRoot || /^\/[a-z]{2}(-[a-z]{2})?([/?#]|$)/i.test(address);
  return new URL(isPath && !hasLanguage ? root + address : address, location.href);
}

/**
 * Fills each `data-field` of a template. A text goes into its element, and an element without a value
 * goes away.
 *
 * @param {DocumentFragment} card
 * @param {Product} product
 * @param {DOMStringMap} data What the Liquid block writes into the attributes of its element.
 * @param {number} at The place in the list.
 */
export function fillProduct(card, product, data, at) {
  const { title, handle, image, price, available, vendor = "" } = product;
  const money = price && toMoney(price.currency, data);
  /**
   * `true` keeps the text of the element.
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
      element.href = translate(`/products/${handle}`, data).href;
    } else if (element instanceof HTMLImageElement && image) {
      fillImage(element, image, at);
    } else if (typeof value === "string" && value) {
      element.textContent = value;
    } else if (!value) {
      element.remove();
    }
  }
}
