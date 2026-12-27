import { formatPrice } from "../market.ts";
import { readProduct } from "../shopify.server.ts";
import type { Route } from "./+types/product.ts";

/** Primrow finds products. The page of a product, the cart and the checkout come from Shopify. */
export const loader = async ({ request, params: { handle } }: Route.LoaderArgs) => ({
  product: await readProduct(request, handle),
});

export default function Product({ loaderData: { product } }: Route.ComponentProps) {
  const { title, description, featuredImage, priceRange } = product;
  const { amount, currencyCode } = priceRange.minVariantPrice;
  return (
    <>
      <title>{title}</title>
      <h1>{title}</h1>
      <p>{formatPrice(amount, currencyCode)}</p>
      {featuredImage && (
        <img src={featuredImage.url} alt={featuredImage.altText ?? ""} width="400" />
      )}
      <p>{description}</p>
    </>
  );
}
