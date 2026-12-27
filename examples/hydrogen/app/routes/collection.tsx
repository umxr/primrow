import type { CollectionParameters } from "@primrow/sdk";
import { serverPrimrow } from "../primrow.server.ts";
import { askPrimrow, primrow, type ShopResults, toParameters } from "../primrow.ts";
import { ProductList } from "../product-list.tsx";
import { readCollection, readProductsOfCollection } from "../shopify.server.ts";
import type { Route } from "./+types/collection.ts";

const ORDERS = {
  "": "Featured",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
};

const parametersOf = ({ url }: Request) =>
  toParameters<NonNullable<CollectionParameters["sort"]>>(url);

/** Shopify knows the text of the collection, and Primrow knows its products and their order. */
export async function loader({ request, params: { handle } }: Route.LoaderArgs) {
  const collection = await readCollection(request, handle);
  const results = await askPrimrow<ShopResults>(
    request,
    (options) => serverPrimrow.collection(collection.id, parametersOf(request), options),
    () => readProductsOfCollection(request, handle),
  );
  return { collection, results };
}
type Data = Awaited<ReturnType<typeof loader>>;

/** The browser needs the ID of the collection before it can ask Primrow itself. */
const known = new Map<string, Data["collection"]>();

export async function clientLoader({ request, params, serverLoader }: Route.ClientLoaderArgs) {
  const collection = known.get(params.handle);
  if (!collection) {
    const data = await serverLoader();
    known.set(params.handle, data.collection);
    return data;
  }
  return askPrimrow<Data>(
    request,
    async (options) => ({
      collection,
      results: await primrow.collection(collection.id, parametersOf(request), options),
    }),
    () => serverLoader(),
  );
}

export default function Collection({ loaderData: { collection, results } }: Route.ComponentProps) {
  return (
    <>
      <title>{collection.title}</title>
      <h1>{collection.title}</h1>
      {collection.description && <p>{collection.description}</p>}
      <ProductList results={results} orders={ORDERS} />
    </>
  );
}
