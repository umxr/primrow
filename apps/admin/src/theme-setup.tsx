import { useEffect, useState } from "react";
import { HelpLink } from "./help.tsx";
import type { Billing } from "./plan.tsx";
import type { CallServer } from "./server.ts";

type State = "live" | "connected" | "waiting" | "no_address" | "too_many_keys";

const READ_AGAIN_MS = 10_000;

const STATES: Record<State, string> = {
  live: "connected",
  connected: "connected",
  waiting: "not connected yet",
  no_address: "problem",
  too_many_keys: "problem",
};
const PROBLEMS: Partial<Record<State, string>> = {
  no_address:
    "The server does not know its public address. The person who operates it must set PUBLIC_URL and start the server again.",
  too_many_keys:
    "Your store has 50 keys, so Primrow cannot make the key for the theme. Delete a key that you do not use.",
};

/**
 * Shopify opens the theme editor with the block in its place. The merchant must save it. The names of
 * the blocks are the files in `extensions/storefront/blocks`. Shopify does not tell which blocks a
 * theme has, unless the app can read the themes.
 */
function editorLinks(shop: string) {
  const app = document.querySelector<HTMLMetaElement>('meta[name="shopify-api-key"]')?.content;
  const link = (parameters: Record<string, string>) =>
    `https://${shop}/admin/themes/current/editor?${new URLSearchParams(parameters)}`;
  const addProducts = (template: string) =>
    link({ template, addAppBlockId: `${app}/results`, target: "newAppsSection" });
  return {
    search: addProducts("search"),
    collection: addProducts("collection"),
    suggestions: link({
      context: "apps",
      template: "index",
      activateAppId: `${app}/suggestions`,
    }),
  };
}

function EditorLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** Reads the state of the theme until the shoppers get products from Primrow. */
export function useTheme(callServer: CallServer) {
  const [state, setState] = useState<State>();
  const [error, setError] = useState<string>();
  /** The merchant sees the links. */
  const [isOpen, setIsOpen] = useState(false);

  const isDone = state === "live";
  useEffect(() => {
    if (isDone) return;
    let timer: ReturnType<typeof setTimeout>;
    let isActive = true;
    let isReading = false;
    let isOld = false;
    const update = async () => {
      // An old answer must not replace a newer one, so only one request is open.
      isOld = isReading;
      if (isReading) return;
      isReading = true;
      clearTimeout(timer);
      try {
        const answer = await callServer<{ state: State }>("GET", "/shopify/theme");
        if (!isActive) return;
        setState(answer.state);
        setError(undefined);
      } catch (error) {
        if (!isActive) return;
        setState(undefined);
        setError((error as Error).message);
      }
      isReading = false;
      // The merchant came back while the server answered.
      if (isOld) return update();
      // Each read is also a request to Shopify, so only a person who looks at it needs a new one.
      if (isOpen) timer = setTimeout(update, READ_AGAIN_MS);
    };
    /** The merchant comes back from the theme editor or from the shop. */
    const comeBack = () => {
      if (document.visibilityState === "visible") update();
    };
    update();
    document.addEventListener("visibilitychange", comeBack);
    return () => {
      isActive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", comeBack);
    };
  }, [callServer, isOpen, isDone]);

  return { state, error, isOpen, setIsOpen };
}

interface ThemeSetupProps {
  theme: ReturnType<typeof useTheme>;
  shop: string;
  /** Only while the shoppers get no products because of the plan. */
  stop: Billing | undefined;
}

/** Tells if the theme can use Primrow, and opens the theme editor at the correct place. */
export function ThemeSetup({ theme, shop, stop }: ThemeSetupProps) {
  const { state, error, isOpen, setIsOpen } = theme;
  const problem = error ?? (state && PROBLEMS[state]);
  const links = editorLinks(shop);
  return (
    <details
      aria-labelledby="theme-setup"
      open={isOpen}
      onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}
    >
      <summary id="theme-setup">
        Primrow in your Shopify theme
        {state ? `: ${STATES[state]}` : error && ": not known"}
      </summary>
      {problem && <p role="alert">{problem}</p>}
      <p role="status">
        {(state === "connected" || state === "live") && "The connection is ready."}
        {state === "waiting" &&
          "Primrow connects your theme approximately 5 minutes after the import of the catalog. You can add the blocks now. Until then, they show the products of Shopify."}
      </p>
      {stop && (
        <p>
          {stop.state === "unknown"
            ? "Shopify did not tell your plan yet, so the blocks show the products of Shopify. You can add the blocks now."
            : "Your store has no plan now, so the blocks show the products of Shopify. You can add the blocks before you select a plan."}
        </p>
      )}
      <p>
        These links open the theme editor for the theme that your shoppers see. Nothing changes for
        them before you click “Save” there. Add the products only one time to each page, because
        each click on the link adds one more block.
      </p>
      <p>
        Did this theme have Primrow before? Then do not add the products again. After an uninstall,
        the section with “Products and filters” can still be in the theme, but hidden.{" "}
        <HelpLink about="Turn Primrow on again" part="app/#turn-primrow-on-again" />
      </p>
      <ul>
        <li>
          <EditorLink href={links.search}>Add the products to the search page</EditorLink>. Then
          hide the product list of the theme on this page.
        </li>
        <li>
          <EditorLink href={links.collection}>Add the products to the collection pages</EditorLink>.
          Then hide the product list of the theme here also.
        </li>
        <li>
          <EditorLink href={links.suggestions}>Turn on the search suggestions</EditorLink>. If
          shoppers then see two lists below the search field, turn off the suggestions of the theme.
        </li>
      </ul>
      <p>
        If the editor does not show “Products and filters” after the first link, your theme is
        probably too old for it.{" "}
        <HelpLink about="Your theme is too old" part="app/#your-theme-is-too-old" />
      </p>
    </details>
  );
}
