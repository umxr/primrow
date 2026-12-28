import { LOCALE } from "@primrow/example-hydrogen/app/market.ts";
import { SearchBox } from "@primrow/example-hydrogen/app/search-box.tsx";
import shopStyles from "@primrow/example-hydrogen/app/styles.css?url";
import type { ReactNode } from "react";
import {
  isRouteErrorResponse,
  Link,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLocation,
  useNavigation,
} from "react-router";
import icon from "../../../assets/icon.svg";
import type { Route } from "./+types/root.ts";
import share from "./share.png";
import styles from "./styles.css?url";

const CODE = "https://github.com/umxr/primrow";
const { VITE_DEMO_URL: address } = import.meta.env;

export const links: Route.LinksFunction = () => [
  { rel: "stylesheet", href: shopStyles },
  { rel: "stylesheet", href: styles },
  { rel: "icon", href: icon },
];

export function Layout({ children }: { children: ReactNode }) {
  const { state } = useNavigation();
  const { pathname, search } = useLocation();
  return (
    <html lang={LOCALE}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta property="og:type" content="website" />
        <meta property="og:title" content="Primrow demo: be a shopper, then be the merchant" />
        <meta
          property="og:description"
          content="Try open source search and merchandising in one minute, without an account."
        />
        {/* X, Slack and LinkedIn need the full addresses. */}
        {address && (
          <>
            <meta property="og:url" content={new URL(address).origin + pathname + search} />
            <meta property="og:image" content={new URL(share, address).href} />
            <meta
              property="og:image:alt"
              content="The Primrow demo: a search for coffee, with a table that the merchant pinned to the top"
            />
          </>
        )}
        <meta name="twitter:card" content="summary_large_image" />
        <Meta />
        <Links />
      </head>
      <body>
        <header>
          <Link to="/" className="home">
            <img src={icon} alt="" width="32" height="32" />
            Primrow demo
          </Link>
          <SearchBox />
        </header>
        <main aria-busy={state !== "idle"}>{children}</main>
        <footer>
          <a href={CODE}>Code</a> <a href={`${CODE}#start-the-full-system`}>Host it yourself</a>
        </footer>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default Outlet;

const MESSAGES: Record<number, [title: string, text: string]> = {
  400: ["This address is not correct", "Search again with the field above."],
  404: ["This page does not exist", "Search for a product, or go to the first page."],
  429: ["Too many requests", "Wait some seconds, and try again."],
};
const DOWN = [
  "The demo is not available now",
  "Try again later. The code and the guide to host Primrow yourself are always available.",
] as const;

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const [title, text] = (isRouteErrorResponse(error) && MESSAGES[error.status]) || DOWN;
  return (
    <>
      <title>{title}</title>
      <h1>{title}</h1>
      <p>{text}</p>
    </>
  );
}
