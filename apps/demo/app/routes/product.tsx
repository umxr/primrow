import { formatPrice } from "@primrow/example-hydrogen/app/market.ts";
import { data } from "react-router";
import { MARKET, products } from "../../catalogue.ts";
import type { Route } from "./+types/product.ts";

export function loader({ params: { handle } }: Route.LoaderArgs) {
  const product = products.find(({ id }) => id === handle);
  if (!product) throw data(null, { status: 404 });
  const { title, description, images, variants } = product;
  return {
    title: title.en ?? "",
    description: description.en ?? "",
    image: images[0]?.url,
    price: variants[0]?.prices[MARKET.id]?.amount ?? "",
  };
}

export default function Product({ loaderData }: Route.ComponentProps) {
  const { title, description, image, price } = loaderData;
  return (
    <>
      <title>{`${title} – Primrow demo`}</title>
      <h1>{title}</h1>
      <img src={image} alt="" width="240" height="240" />
      <p>{formatPrice(price, MARKET.currency)}</p>
      <p>{description}</p>
      <p>This product is invented, so you cannot buy it.</p>
    </>
  );
}
