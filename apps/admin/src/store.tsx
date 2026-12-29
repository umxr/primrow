import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useFilters } from "./filters.ts";
import { Filters } from "./filters-page.tsx";
import { HelpLink } from "./help.tsx";
import { History } from "./history.tsx";
import { type ApiKey, ApiKeys } from "./keys.tsx";
import { Merchandising } from "./merchandising.tsx";
import { type Message, People, type Person, type Role } from "./people.tsx";
import { Reports } from "./reports.tsx";
import type { CallServer } from "./server.ts";
import type { AskPermission } from "./theme-order.tsx";
import { Words } from "./words.tsx";

const VIEWS = {
  merchandising: "Merchandising",
  words: "Synonyms and redirects",
  filters: "Filters",
  reports: "Reports",
  history: "History",
  people: "People and keys",
};
export type ViewName = keyof typeof VIEWS;
/** The part of the documentation about each view. */
const HELP: Record<ViewName, string> = {
  merchandising: "app/#merchandising",
  words: "app/#synonyms-and-redirects",
  filters: "app/#filters",
  reports: "app/#reports",
  history: "app/#history",
  people: "app/#people-and-keys",
};
/** The browser remembers the view that the person used last. */
const SELECTED_VIEW = "primrow-view";

// A browser can refuse the storage to a page in a frame, such as the Shopify admin.
function readSelected(): ViewName {
  try {
    const name = localStorage.getItem(SELECTED_VIEW) ?? "";
    return Object.hasOwn(VIEWS, name) ? (name as ViewName) : "merchandising";
  } catch {
    return "merchandising";
  }
}
function remember(view: ViewName) {
  try {
    localStorage.setItem(SELECTED_VIEW, view);
  } catch {
    // The page then opens with the first view.
  }
}

interface StoreProps {
  callServer: CallServer;
  hasSignIn: boolean;
  /** Only in the Shopify admin. */
  askPermission?: AskPermission;
  /** The part above the views. The role is absent until the server tells it. */
  top?: (parts: { role: Role | undefined; open: (view: ViewName) => void }) => ReactNode;
}

/** What a person sees of a store, in the Shopify admin and outside of it. */
export function Store({ callServer, hasSignIn, askPermission, top }: StoreProps) {
  const [view, setView] = useState(readSelected);
  const [people, setPeople] = useState<Person[]>();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  /** Counts the keys that this page made or deleted. */
  const keyChanges = useRef(0);
  /** The number of the last request for the keys, and of the request that gave the present list. */
  const keyReads = useRef({ last: 0, used: 0 });
  const [error, setError] = useState<string>();
  /** Not in the view, because the owner can open a different view before all is done. */
  const [messages, setMessages] = useState<Message[]>([]);
  /** The work of a view that is not open now. */
  const [lost, setLost] = useState<string>();

  // Not in the view, because the person can open a different view before they save.
  const filters = useFilters(callServer);

  const readPeople = useCallback(async () => {
    setPeople((await callServer<{ people: Person[] }>("GET", "/v1/people")).people);
  }, [callServer]);
  useEffect(() => {
    readPeople().catch((error: Error) => setError(error.message));
  }, [readPeople]);

  const readKeys = useCallback(async () => {
    for (;;) {
      const before = keyChanges.current;
      const read = ++keyReads.current.last;
      const { keys } = await callServer<{ keys: ApiKey[] }>("GET", "/v1/keys");
      // The page has a newer list.
      if (read < keyReads.current.used) return;
      // Else a list from before a change takes this change back on the page.
      if (keyChanges.current === before) {
        keyReads.current.used = read;
        return setKeys(keys);
      }
    }
  }, [callServer]);
  const changeKeys = useCallback((change: (keys: ApiKey[]) => ApiKey[]) => {
    keyChanges.current++;
    setKeys(change);
  }, []);

  const role = people?.find(({ isYou }) => isYou)?.role;
  const isOwner = role === "owner";
  const canEdit = isOwner || role === "editor";
  const textOfLost = (view: ViewName, message: string) =>
    `Your last work in “${VIEWS[view]}” is not complete. ${message}`;
  function select(name: ViewName) {
    remember(name);
    setView(name);
    setLost(undefined);
    setMessages((all) => all.filter(({ limited }) => limited));
  }
  const nav = useRef<HTMLElement>(null);
  /** From a button outside of the views. The person then continues at the view. */
  function open(name: ViewName) {
    select(name);
    nav.current?.scrollIntoView();
    const buttons = nav.current?.querySelectorAll("button");
    buttons?.[Object.keys(VIEWS).indexOf(name)]?.focus({ preventScroll: true });
  }
  const onLostIn = (view: ViewName) => (message: string) => setLost(textOfLost(view, message));
  return (
    <>
      {top?.({ role, open })}
      <nav aria-label="Primrow" ref={nav}>
        {(Object.keys(VIEWS) as ViewName[]).map((name) => (
          <button
            key={name}
            type="button"
            aria-current={name === view ? "page" : undefined}
            onClick={() => select(name)}
          >
            {VIEWS[name]}
          </button>
        ))}
        <HelpLink about={VIEWS[view]} part={HELP[view]}>
          Help
        </HelpLink>
      </nav>
      {error && <p role="alert">{error}</p>}
      {lost && <p role="alert">{lost}</p>}
      {view !== "filters" && filters.hasChanges && filters.saveError && (
        <p role="alert">{textOfLost("filters", filters.saveError)}</p>
      )}
      {view === "merchandising" && (
        <Merchandising
          {...{ callServer, canEdit, askPermission }}
          onLost={onLostIn("merchandising")}
        />
      )}
      {view === "words" && <Words {...{ callServer, canEdit }} onLost={onLostIn("words")} />}
      {view === "filters" && <Filters {...{ callServer, canEdit, ...filters }} />}
      {view === "reports" && (
        <Reports {...{ callServer, canEdit, askPermission }} onLost={onLostIn("reports")} />
      )}
      {view === "history" && (
        <History {...{ callServer, canEdit, people }} onLost={onLostIn("history")} />
      )}
      {view === "people" && (
        <>
          {people ? (
            <People
              {...{ callServer, people, isOwner, hasSignIn, keys, readKeys, messages, setMessages }}
              onChange={readPeople}
            />
          ) : (
            !error && <p>Reading the people…</p>
          )}
          <ApiKeys {...{ callServer, isOwner, people, keys, readKeys, changeKeys }} />
        </>
      )}
    </>
  );
}
