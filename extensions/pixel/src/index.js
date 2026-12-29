// Tells Primrow the products that a shopper adds to the cart and orders. Shopify runs this in a
// sandbox, also on the pages of the checkout, and only when the shopper permits the analytics. The
// sandbox has `fetch`, but it does not guarantee `crypto` or `URL`.

/**
 * The parts of the events that Primrow uses. It does not read the name, the address or the number of
 * the order.
 *
 * @typedef {{ amount: number, currencyCode: string }} Money
 * @typedef {{ product: { id: string | null }, price: Money } | null} Variant
 * @typedef {{ variant: Variant, quantity: number, finalLinePrice?: Money }} LineItem
 * @typedef {{ data: { cartLine: { merchandise: Variant, quantity: number } | null } }} Added
 * @typedef {{ currencyCode: string | null, subtotalPrice: Money | null, lineItems: LineItem[] }} Checkout
 * @typedef {{ data: { checkout: Checkout } }} Completed
 *
 * @typedef {object} Pixel
 * @property {{ subscribe(name: string, run: (event: any) => Promise<void>): void }} analytics
 * @property {{ localStorage: {
 *   getItem(name: string): Promise<string | null>,
 *   setItem(name: string, value: string): Promise<void>,
 * } }} browser
 * @property {{ url: string, key: string }} settings
 */

/** The blocks of the theme write it. See `primrow-events.js`. */
const VISIT = "primrow:session";
const VISIT_MS = 30 * 60_000;
/** The server accepts this number in one order. */
const MAX_PRODUCTS = 100;

/** A UUID. It only stops a second count of the same event, so it needs no secure random numbers. */
const newId = () =>
  "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );

/** Shopify gives a number here, and the search gives a longer ID. @param {Variant} variant */
const productOf = (variant) =>
  variant?.product.id && `gid://shopify/Product/${variant.product.id.replace(/^.*\//, "")}`;

/** @param {Pixel} pixel */
function start({ analytics, browser, settings }) {
  /** Gives the visit of the shopper. A shopper who did not search has none. */
  async function readVisit() {
    try {
      const visit = JSON.parse((await browser.localStorage.getItem(VISIT)) ?? "null");
      return visit && Math.abs(Date.now() - visit.time) < VISIT_MS ? visit : undefined;
    } catch {
      return undefined;
    }
  }

  /** @param {{ id: string, country: string }} visit @param {object} event */
  const tell = ({ id: session, country }, event) =>
    fetch(`${settings.url.replace(/\/+$/, "")}/v1/events?key=${encodeURIComponent(settings.key)}`, {
      method: "POST",
      body: JSON.stringify({
        consent: true,
        session,
        country,
        events: [{ id: newId(), ...event }],
      }),
      keepalive: true,
    }).catch(() => {});

  analytics.subscribe("product_added_to_cart", async (/** @type {Added} */ { data }) => {
    const product = productOf(data.cartLine?.merchandise ?? null);
    const visit = await readVisit();
    if (!visit || !product || !data.cartLine) return;
    // The shopper is active, so the visit does not end before the checkout.
    const next = JSON.stringify({ ...visit, time: Date.now() });
    await browser.localStorage.setItem(VISIT, next);
    await tell(visit, { type: "cart", product, quantity: data.cartLine.quantity });
  });

  analytics.subscribe("checkout_completed", async (/** @type {Completed} */ { data }) => {
    const visit = await readVisit();
    if (!visit) return;
    const { currencyCode, subtotalPrice, lineItems } = data.checkout;
    // The code for no currency. The server refuses an order without a code.
    const currency = currencyCode ?? subtotalPrice?.currencyCode ?? "XXX";
    const lines = lineItems.map(({ variant, quantity, finalLinePrice }) => ({
      ...{ product: productOf(variant), quantity },
      // An old checkout has no price for the line.
      price: finalLinePrice?.amount ?? (variant?.price.amount ?? 0) * quantity,
    }));
    // The price of a line does not contain a discount for the full order, but the subtotal does. Each
    // line thus gets its part of this discount.
    const sum = lines.reduce((all, { price }) => all + price, 0);
    const paid = subtotalPrice && sum > 0 ? Math.min(1, subtotalPrice.amount / sum) : 1;
    // A product that the merchant wrote by hand into an order has no ID.
    const products = lines.flatMap(({ product, quantity, price }) =>
      // 0.1 + 0.2 is a number with 17 digits.
      product ? [{ product, quantity, amount: String(Number((price * paid).toFixed(4))) }] : [],
    );
    for (let at = 0; at < products.length; at += MAX_PRODUCTS) {
      const part = products.slice(at, at + MAX_PRODUCTS);
      await tell(visit, { type: "order", currency, products: part });
    }
  });
}

// The package `@shopify/web-pixels-extension` does only this.
/** @type {any} */ (globalThis).shopify.extend("WebPixel::Render", start);
