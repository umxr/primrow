import { type ReactNode, useEffect, useRef, useState } from "react";
import { CatalogImport, useCatalog } from "./catalog.tsx";
import type { Role } from "./people.tsx";
import { type CallServer, ServerError } from "./server.ts";
import type { ViewName } from "./store.tsx";
import { ThemeSetup, useTheme } from "./theme-setup.tsx";

/** "none": the page does not know it yet. */
type State = "complete" | "open" | "unknown" | "none";
const MARKS: Record<State, [mark: string, name: string]> = {
  complete: ["✓", "Complete"],
  open: ["○", "Not complete"],
  unknown: ["?", "Not known"],
  none: ["…", "Checking"],
};

/** Reads the address now, and again after each change that the page made. */
function useFact<T>(callServer: CallServer, path: string | undefined, changes = 0) {
  const [fact, setFact] = useState<{ data?: T; error?: Error }>({});
  useEffect(() => {
    if (!path) return;
    let isNewest = true;
    callServer<T>("GET", path).then(
      (data) => isNewest && setFact({ data }),
      (error: Error) => isNewest && setFact({ error }),
    );
    return () => {
      isNewest = false;
    };
  }, [callServer, path, changes]);
  return fact;
}

function stateOf<T>(
  { data, error }: { data?: T; error?: unknown },
  isComplete: (data: T) => boolean,
) {
  if (data !== undefined) return isComplete(data) ? "complete" : "open";
  return error ? "unknown" : "none";
}

function Step({ state, children }: { state: State; children: ReactNode }) {
  const [mark, name] = MARKS[state];
  return (
    <li>
      <span role="img" aria-label={name} className={`mark ${state}`}>
        {mark}
      </span>
      <div>{children}</div>
    </li>
  );
}

interface FirstStepsProps {
  callServer: CallServer;
  shop: string;
  /** The person closed the list in an earlier visit. */
  wasClosed: boolean;
  /** Absent until the server tells it. */
  role: Role | undefined;
  /** Opens a view of the store. */
  open: (view: ViewName) => void;
  /** The number of changes that this page made, for each address. */
  changes: Record<string, number>;
}

/**
 * Shows a new merchant what is complete and what is next. Without the list, only the catalog and the
 * theme stay, because no view has them.
 */
export function FirstSteps(props: FirstStepsProps) {
  const { callServer, shop, wasClosed, role, open, changes } = props;
  const [isClosed, setIsClosed] = useState(wasClosed);
  const [isShown, setIsShown] = useState(false);
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const place = useRef<HTMLDivElement>(null);

  const status = useCatalog(callServer);
  const theme = useTheme(callServer);
  const versions = useFact<{ versions: object[] }>(
    callServer,
    isClosed ? undefined : "/v1/rules/versions",
    changes["/v1/rules/publish"],
  );
  // The server asks Shopify for this one, so only the list reads it.
  const tracking = useFact<{ state: "on" | "waiting" | "off" }>(
    callServer,
    isShown && !isClosed ? "/v1/order-tracking" : undefined,
    changes["/v1/order-tracking"],
  );

  const catalog = stateOf(
    {
      ...(typeof status === "object" && { data: status }),
      error: status === "unreachable",
    },
    ({ state }) => state === "done",
  );
  const isConnected = theme.state === "connected" || theme.state === "live";
  const connection = stateOf({ data: theme.state, error: theme.error }, () => isConnected);
  const live = stateOf({ data: theme.state, error: theme.error }, (state) => state === "live");
  const rules = stateOf(versions, ({ versions }) => versions.length > 0);
  const orders = stateOf(tracking, ({ state }) => state !== "off");

  // The import of each day and a problem of the server do not bring the list back. The list then stays
  // until the next visit, because the page must not move while the merchant works below it.
  if (!isShown && [connection, live, rules].includes("open")) setIsShown(true);
  const isComplete = [catalog, connection, live, rules].every((state) => state === "complete");
  const canEdit = role === "owner" || role === "editor";

  async function close() {
    if (isBusy) return;
    setIsBusy(true);
    setError(undefined);
    try {
      await callServer("DELETE", "/shopify/first-steps");
      setIsClosed(true);
      // The button with the focus goes away.
      place.current?.focus();
    } catch (error) {
      setError((error as Error).message);
    }
    setIsBusy(false);
  }

  const catalogPart = <CatalogImport status={status} />;
  const themePart = <ThemeSetup theme={theme} shop={shop} />;
  return (
    <div ref={place} tabIndex={-1}>
      {isClosed || !isShown ? (
        <>
          {catalogPart}
          {themePart}
        </>
      ) : (
        <section aria-labelledby="first-steps">
          <div className="bar">
            <h2 id="first-steps">First steps</h2>
            <button type="button" aria-disabled={isBusy} onClick={close}>
              Close this list
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          <p role="status">{isComplete && "All necessary steps are complete."}</p>
          {role === "viewer" && (
            <p className="note">You can only read here. An owner or an editor does these steps.</p>
          )}
          <ol className="steps">
            <Step state={catalog}>{catalogPart}</Step>
            <Step state={connection}>
              {themePart}
              {live !== "complete" && !theme.isOpen && (
                <p className="detail">Open this part to add the products to your theme.</p>
              )}
            </Step>
            <Step state={live}>
              <h3>Show Primrow to your shoppers</h3>
              {live !== "complete" && (
                <>
                  <p className="detail">
                    Add the products to your theme, and save it. Then open the{" "}
                    <a href={`https://${shop}/search`} target="_blank" rel="noreferrer">
                      search page of your shop
                    </a>{" "}
                    one time. A page in the theme editor or in a preview does not count.
                  </p>
                  <p className="detail">
                    Do you have your own storefront and no theme? Primrow cannot complete this step
                    for it. Close this list when your storefront shows the products.
                  </p>
                </>
              )}
            </Step>
            <Step state={rules}>
              <h3>Publish your first rule</h3>
              {rules !== "complete" && (
                <p className="detail">
                  A rule gives products their place in a collection or in a search. A synonym or a
                  redirect also completes this step.
                </p>
              )}
              {rules !== "complete" && canEdit && (
                <button type="button" onClick={() => open("merchandising")}>
                  Select a collection or a search
                </button>
              )}
            </Step>
            {!(tracking.error instanceof ServerError && tracking.error.status === 501) && (
              <Step state={orders}>
                <h3>Count the orders</h3>
                {orders !== "complete" && (
                  <p className="detail">
                    This step is optional. It tells you which orders come from a search. Shopify
                    asks you for a permission.
                  </p>
                )}
                {orders !== "complete" && canEdit && (
                  <button type="button" onClick={() => open("reports")}>
                    Go to the count
                  </button>
                )}
              </Step>
            )}
          </ol>
        </section>
      )}
    </div>
  );
}
