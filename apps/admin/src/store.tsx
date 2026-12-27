import { useCallback, useEffect, useState } from "react";
import { useFilters } from "./filters.ts";
import { Filters } from "./filters-page.tsx";
import { History } from "./history.tsx";
import { ApiKeys } from "./keys.tsx";
import { Merchandising } from "./merchandising.tsx";
import { People, type Person } from "./people.tsx";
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
type ViewName = keyof typeof VIEWS;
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
}

/** What a person sees of a store, in the Shopify admin and outside of it. */
export function Store({ callServer, hasSignIn, askPermission }: StoreProps) {
  const [view, setView] = useState(readSelected);
  const [people, setPeople] = useState<Person[]>();
  const [error, setError] = useState<string>();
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

  const role = people?.find(({ isYou }) => isYou)?.role;
  const isOwner = role === "owner";
  const canEdit = isOwner || role === "editor";
  const textOfLost = (view: ViewName, message: string) =>
    `Your last work in “${VIEWS[view]}” is not complete. ${message}`;
  const onLostIn = (view: ViewName) => (message: string) => setLost(textOfLost(view, message));
  return (
    <>
      <nav aria-label="Primrow">
        {(Object.keys(VIEWS) as ViewName[]).map((name) => (
          <button
            key={name}
            type="button"
            aria-current={name === view ? "page" : undefined}
            onClick={() => {
              remember(name);
              setView(name);
              setLost(undefined);
            }}
          >
            {VIEWS[name]}
          </button>
        ))}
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
            <People {...{ callServer, people, isOwner, hasSignIn }} onChange={readPeople} />
          ) : (
            !error && <p>Reading the people…</p>
          )}
          <ApiKeys {...{ callServer, isOwner }} />
        </>
      )}
    </>
  );
}
