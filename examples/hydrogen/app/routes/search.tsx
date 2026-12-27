import type { Primrow, SearchParameters } from "@primrow/sdk";
import { redirect } from "react-router";
import { serverPrimrow } from "../primrow.server.ts";
import { askPrimrow, primrow, type ShopResults, toParameters } from "../primrow.ts";
import { ProductList } from "../product-list.tsx";
import { searchShopify } from "../shopify.server.ts";
import type { Route } from "./+types/search.ts";

const ORDERS = {
  "": "Best match",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
};

async function search(request: Request, from: Primrow, other: (q: string) => Promise<Data>) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const parameters = toParameters<NonNullable<SearchParameters["sort"]>>(request.url);
  const data = await askPrimrow<Data>(
    request,
    async (options) => ({ q, results: await from.search({ q, ...parameters }, options) }),
    () => other(q),
  );
  // For some texts, the merchant shows a page and not the products.
  if (data.results.redirect) throw redirect(data.results.redirect);
  return data;
}
type Data = { q: string; results: ShopResults };

/** The first page comes from the server, so that it operates without JavaScript. */
export const loader = ({ request }: Route.LoaderArgs) =>
  search(request, serverPrimrow, async (q) => ({ q, results: await searchShopify(request, q) }));

/** After that, the browser asks Primrow itself, because this is faster. */
export const clientLoader = ({ request, serverLoader }: Route.ClientLoaderArgs) =>
  search(request, primrow, () => serverLoader());

export default function Search({ loaderData: { q, results } }: Route.ComponentProps) {
  return (
    <>
      <title>{q ? `Search: ${q}` : "All products"}</title>
      <h1>{q ? `Results for “${q}”` : "All products"}</h1>
      {results.partial && <p>No product has all these words. These have some of them:</p>}
      <ProductList results={results} orders={ORDERS} q={q} />
    </>
  );
}
