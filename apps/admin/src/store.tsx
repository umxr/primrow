import { useCallback, useEffect, useState } from "react";
import { ApiKeys } from "./keys.tsx";
import { Merchandising } from "./merchandising.tsx";
import { People, type Person } from "./people.tsx";
import type { CallServer } from "./server.ts";

const VIEWS = { merchandising: "Merchandising", people: "People and keys" };
type ViewName = keyof typeof VIEWS;
/** The browser remembers the view that the person used last. */
const SELECTED_VIEW = "primrow-view";

// A browser can refuse the storage to a page in a frame, such as the Shopify admin.
function readSelected(): ViewName {
  try {
    return localStorage.getItem(SELECTED_VIEW) === "people" ? "people" : "merchandising";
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

/** What a person sees of a store, in the Shopify admin and outside of it. */
export function Store({ callServer, hasSignIn }: { callServer: CallServer; hasSignIn: boolean }) {
  const [view, setView] = useState(readSelected);
  const [people, setPeople] = useState<Person[]>();
  const [error, setError] = useState<string>();

  const readPeople = useCallback(async () => {
    setPeople((await callServer<{ people: Person[] }>("GET", "/v1/people")).people);
  }, [callServer]);
  useEffect(() => {
    readPeople().catch((error: Error) => setError(error.message));
  }, [readPeople]);

  const role = people?.find(({ isYou }) => isYou)?.role;
  const isOwner = role === "owner";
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
            }}
          >
            {VIEWS[name]}
          </button>
        ))}
      </nav>
      {error && <p role="alert">{error}</p>}
      {view === "merchandising" ? (
        <Merchandising callServer={callServer} canEdit={isOwner || role === "editor"} />
      ) : (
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
