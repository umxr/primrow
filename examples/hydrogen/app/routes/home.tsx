import { Link } from "react-router";
import { readCollections } from "../shopify.server.ts";
import type { Route } from "./+types/home.ts";

export const loader = async ({ request }: Route.LoaderArgs) => ({
  collections: await readCollections(request),
});

export default function Home({ loaderData: { collections } }: Route.ComponentProps) {
  return (
    <>
      <title>Example shop</title>
      <h1>Example shop</h1>
      <ul>
        {collections.map(({ id, handle, title }) => (
          <li key={id}>
            <Link to={`/collections/${handle}`}>{title}</Link>
          </li>
        ))}
      </ul>
    </>
  );
}
