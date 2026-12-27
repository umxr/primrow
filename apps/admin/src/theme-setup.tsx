import { useEffect, useState } from "react";
import type { CallServer } from "./server.ts";

type State = "connected" | "waiting" | "no_address" | "too_many_keys";

const READ_AGAIN_MS = 10_000;

const STATES: Record<State, string> = {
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

/** Tells if the theme can use Primrow, and opens the theme editor at the correct place. */
export function ThemeSetup({ callServer, shop }: { callServer: CallServer; shop: string }) {
  const [state, setState] = useState<State>();
  const [error, setError] = useState<string>();
  const [isOpen, setIsOpen] = useState(false);

  const isDone = state === "connected";
  useEffect(() => {
    if (isDone) return;
    let timer: ReturnType<typeof setTimeout>;
    let isActive = true;
    const update = async () => {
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
      // Each read is also a request to Shopify, so only a person who looks at it needs a new one.
      if (isOpen) timer = setTimeout(update, READ_AGAIN_MS);
    };
    update();
    return () => {
      isActive = false;
      clearTimeout(timer);
    };
  }, [callServer, isOpen, isDone]);

  const problem = error ?? (state && PROBLEMS[state]);
  const links = editorLinks(shop);
  return (
    <details
      aria-labelledby="theme-setup"
      onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}
    >
      <summary id="theme-setup">
        Primrow in your Shopify theme
        {state ? `: ${STATES[state]}` : error && ": not known"}
      </summary>
      {problem && <p role="alert">{problem}</p>}
      <p role="status">
        {state === "connected" && "Your theme can use Primrow."}
        {state === "waiting" &&
          "Primrow connects your theme approximately 5 minutes after the import of the catalog. You can add the blocks now. Until then, they show the products of Shopify."}
      </p>
      <p>
        These links open the theme editor for the theme that your shoppers see. Nothing changes for
        them before you click “Save” there. Add the products only one time to each page, because
        each click on the link adds one more block.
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
          <EditorLink href={links.suggestions}>Turn on the search suggestions</EditorLink>. If the
          theme has its own suggestions, turn them off.
        </li>
      </ul>
    </details>
  );
}
