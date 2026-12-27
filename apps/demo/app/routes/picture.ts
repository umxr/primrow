import { pictures } from "../../catalogue.ts";
import type { Route } from "./+types/picture.ts";

/** An emoji on a color that depends on the name of the product. */
export function loader({ params: { file } }: Route.LoaderArgs) {
  const handle = file.replace(/\.svg$/, "");
  const picture = pictures.get(handle);
  if (!picture) return new Response(null, { status: 404 });
  const color = [...handle].reduce((sum, letter) => sum + letter.charCodeAt(0) * 7, 0) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="hsl(${color} 50% 88%)"/><text x="100" y="104" font-size="96" text-anchor="middle" dominant-baseline="central">${picture}</text></svg>`;
  return new Response(svg, {
    headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" },
  });
}
