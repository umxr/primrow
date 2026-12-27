import {
  createPrimrow,
  type Filters,
  type Primrow,
  PrimrowError,
  type SearchResults,
} from "@primrow/sdk";
import { COUNTRY, LOCALE } from "./market.ts";

export const PAGE_SIZE = 24;
/** After this time, the shopper gets the products of Shopify. */
const TIMEOUT_MS = 1000;

/** The products of Shopify have no filters, so the page must not show any. */
export type ShopResults = SearchResults & { isFromShopify?: true };

export const connect = (key: string): Primrow =>
  createPrimrow({ url: import.meta.env.VITE_PRIMROW_URL, key, country: COUNTRY, locale: LOCALE });

/** For the browser. All people can read this key, and it can only search. */
export const primrow = connect(import.meta.env.VITE_PRIMROW_KEY);

/** Reads the filters, the order and the page from the address of the storefront. */
export function toParameters<Sort extends string>(address: string) {
  const { searchParams } = new URL(address);
  const filters: Filters = {};
  for (const name of searchParams.keys()) {
    // An address can also have other names, such as "utm_source". An empty price is no filter.
    if (name.startsWith("filter.")) {
      filters[name as keyof Filters] = searchParams.getAll(name).filter(Boolean);
    }
  }
  return {
    filters,
    // The filters that the merchant selected in Primrow.
    count: ["store"],
    // Primrow refuses an order that it does not know.
    sort: (searchParams.get("sort") || undefined) as Sort | undefined,
    page: Number(searchParams.get("page") ?? 1),
    limit: PAGE_SIZE,
  };
}

/**
 * The shop must continue to sell when Primrow does not answer. `other` then gives the products. This
 * is also the answer for an address with a filter, an order or a page that does not exist.
 */
export async function askPrimrow<T>(
  { signal }: Request,
  ask: (options: { signal: AbortSignal }) => Promise<T>,
  other: () => Promise<T>,
): Promise<T> {
  try {
    return await ask({ signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
  } catch (error) {
    // The shopper left the page.
    signal.throwIfAborted();
    // The message of Primrow can contain text from the address, which must not go into a log.
    const isRefusal = error instanceof PrimrowError;
    console.error("Primrow:", isRefusal ? `status ${error.status}` : String(error));
    return other();
  }
}
