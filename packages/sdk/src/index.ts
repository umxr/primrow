import type { components, paths } from "./schema.ts";

type Schemas = components["schemas"];
export type Product = Schemas["Product"];
/** The values of one filter, with the number of products of each. */
export type FilterValues = Schemas["FilterValues"];
export type SearchResults = Schemas["SearchResults"];
export type Completions = Schemas["Completions"];

/** The names are those of the API, such as "filter.option.Color" or "filter.price.max". */
export type Filters = Record<`filter.${string}`, Value | readonly Value[] | undefined>;
/** A filter for the products that are not available does not exist, so there is no `false`. */
type Value = string | number | true;

type QueryOf<Path extends "/v1/search" | "/v1/autocomplete" | "/v1/collections/{id}/products"> =
  paths[Path]["get"]["parameters"]["query"];
/** A parameter can also be undefined, because a page often has no value for it. */
type Optional<T> = { [Name in keyof T]?: T[Name] | undefined };
type ListOf<Query> = Optional<Omit<Query, `filter.${string}` | "filters">> & {
  filters?: Filters | undefined;
};
export type SearchParameters = ListOf<QueryOf<"/v1/search">>;
export type CollectionParameters = ListOf<QueryOf<"/v1/collections/{id}/products">>;
export type AutocompleteParameters = Optional<Omit<QueryOf<"/v1/autocomplete">, "q">> & {
  /** The text that the shopper writes now. The last word can be incomplete. */
  q: string;
};

export interface PrimrowOptions {
  /** The address of the Primrow server. */
  url: string;
  /** A public key (pk_) for a page. Use a secret key (sk_) only on a server. */
  key: string;
  /** The country of the shopper, such as "GB". Each request can have a different one. */
  country?: string | undefined;
  /** The ID of a market, in place of the country. */
  market?: string | undefined;
  /** The language of the shopper, such as "en". */
  locale: string;
  fetch?: typeof fetch | undefined;
}

export interface RequestOptions {
  /** Stops the request, for example when the shopper writes the next letter. */
  signal?: AbortSignal | undefined;
}

/** The server refused the request. The message tells the reason to a developer. */
export class PrimrowError extends Error {
  override name = "PrimrowError";
  readonly status: number;
  /** The seconds to wait before a new request. */
  readonly retryAfter: number | undefined;

  constructor(message: string, status: number, retryAfter?: number) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export interface Primrow {
  /** Searches the products. Without words, it gives all products. */
  search(parameters?: SearchParameters, options?: RequestOptions): Promise<SearchResults>;
  /** Gives the best products while the shopper writes. */
  autocomplete(parameters: AutocompleteParameters, options?: RequestOptions): Promise<Completions>;
  /** Lists the products of a collection. */
  collection(
    id: string,
    parameters?: CollectionParameters,
    options?: RequestOptions,
  ): Promise<SearchResults>;
}

/** The three requests have the same parameters, but a different order of products. */
type AnyParameters = Omit<SearchParameters, "sort"> & { sort?: string | undefined };
type Parameters = Record<string, Value | readonly Value[] | undefined>;

/** A page often has no value for a parameter. The default then stays. */
const withValues = (all: Parameters) =>
  Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined)) as Parameters;

export function createPrimrow({
  url,
  key,
  country,
  market,
  locale,
  fetch: send = globalThis.fetch,
}: PrimrowOptions): Primrow {
  async function get<T>(
    path: string,
    { filters = {}, ...parameters }: AnyParameters,
    { signal }: RequestOptions = {},
  ): Promise<T> {
    // A page can take the filters from its own address, where a visitor can write each name.
    const wrong = Object.keys(filters).find((name) => !name.startsWith("filter."));
    if (wrong !== undefined) throw new TypeError(`"${wrong}" is not the name of a filter`);

    const isSecret = !key.startsWith("pk_");
    const own = withValues(parameters);
    const all: Parameters = {
      locale,
      ...(!("country" in own || "market" in own) && { country, market }),
      // Before a request with a header, a browser asks the server for permission, for each address.
      ...(!isSecret && { key }),
      ...own,
      ...filters,
    };
    const query = new URLSearchParams();
    for (const [name, values] of Object.entries(all)) {
      for (const value of [values].flat()) if (value !== undefined) query.append(name, `${value}`);
    }

    const response = await send(`${url.replace(/\/+$/, "")}/v1/${path}?${query}`, {
      ...(isSecret && { headers: { authorization: `Bearer ${key}` } }),
      ...(signal && { signal }),
    });
    // A proxy in front of the server can answer with a page.
    const body = await response.json().catch((error) => {
      if (!(error instanceof SyntaxError)) throw error;
    });
    if (response.ok && body) return body;
    const wait = Number(response.headers.get("retry-after"));
    const message =
      typeof body?.error === "string"
        ? body.error
        : `The server gave no correct answer (status ${response.status})`;
    throw new PrimrowError(message, response.status, wait > 0 ? wait : undefined);
  }

  return {
    search: (parameters = {}, options) => get("search", parameters, options),
    autocomplete: (parameters, options) => get("autocomplete", parameters, options),
    collection: (id, parameters = {}, options) =>
      get(`collections/${encodeURIComponent(id)}/products`, parameters, options),
  };
}
