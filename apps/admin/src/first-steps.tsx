import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { CatalogImport, type CatalogStatus } from "./catalog.tsx";
import type { Role } from "./people.tsx";
import { PlansLink } from "./plan.tsx";
import { type CallServer, ServerError } from "./server.ts";
import type { ViewName } from "./store.tsx";
import { StoppedBy } from "./theme-order.tsx";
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

interface StepProps {
  state: State;
  /** The step keeps its place. */
  isHidden?: boolean;
  children: ReactNode;
}
/**
 * The content must have the same height in each state. An answer can come late, and the person then
 * works below the list already.
 */
function Step({ state, isHidden = false, children }: StepProps) {
  const [mark, name] = MARKS[state];
  return (
    <li style={isHidden ? { visibility: "hidden" } : undefined}>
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
  /**
   * The server tells it before the page shows something, because a list that appears later moves the
   * page below the person. The list then stays until the next visit, also when all steps are complete.
   */
  needsSteps: boolean;
  /** Only while the shoppers get no products because the store has no plan. This is no fault of the theme. */
  plansUrl: string | undefined;
  /** Absent until the server tells it. */
  role: Role | undefined;
  /** Opens a view of the store. */
  open: (view: ViewName) => void;
  /** The state of the import. */
  status: CatalogStatus;
  /** The number of changes that this page made, for each address. */
  changes: Record<string, number>;
}

/**
 * Shows a new merchant what is complete and what is next. Without the list, only the catalog and the
 * theme stay, because no view has them.
 */
export function FirstSteps(props: FirstStepsProps) {
  const { callServer, shop, needsSteps, plansUrl, role, open, status, changes } = props;
  const [isShown, setIsShown] = useState(needsSteps);
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  const isByOperator = useContext(StoppedBy) === "operator";

  const theme = useTheme(callServer);
  const versions = useFact<{ versions: object[] }>(
    callServer,
    isShown ? "/v1/rules/versions" : undefined,
    changes["/v1/rules/publish"],
  );
  // The server asks Shopify for this one, so only the list reads it.
  const tracking = useFact<{ state: "on" | "waiting" | "off" }>(
    callServer,
    isShown ? "/v1/order-tracking" : undefined,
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
  const live = stateOf(
    { data: theme.state, error: theme.error },
    (state) => state === "live" && !plansUrl,
  );
  const rules = stateOf(versions, ({ versions }) => versions.length > 0);
  const orders = stateOf(tracking, ({ state }) => state !== "off");
  const cannotCount = tracking.error instanceof ServerError && tracking.error.status === 501;

  const isComplete = [catalog, connection, live, rules].every((state) => state === "complete");
  const canEdit = role === "owner" || role === "editor";

  async function close() {
    if (isBusy) return;
    setIsBusy(true);
    setError(undefined);
    try {
      await callServer("DELETE", "/shopify/first-steps");
      setIsShown(false);
      // The button with the focus goes away.
      place.current?.focus();
    } catch (error) {
      setError((error as Error).message);
    }
    setIsBusy(false);
  }

  const catalogPart = <CatalogImport status={status} />;
  const themePart = <ThemeSetup {...{ theme, shop }} needsPlan={plansUrl !== undefined} />;
  return (
    <div ref={place} tabIndex={-1}>
      {!isShown ? (
        <>
          {catalogPart}
          {themePart}
        </>
      ) : (
        <section aria-labelledby="first-steps">
          <div className="bar">
            <h2 id="first-steps">First steps</h2>
            <p role="status">{isComplete && "All necessary steps are complete."}</p>
            <button type="button" aria-disabled={isBusy} onClick={close}>
              Close this list
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          {role === "viewer" && (
            <p className="note">You can only read here. An owner or an editor does these steps.</p>
          )}
          <ol className="steps">
            <Step state={catalog}>{catalogPart}</Step>
            <Step state={connection}>
              {themePart}
              {!theme.isOpen && (
                <p className="detail">Open this part to add the products to your theme.</p>
              )}
            </Step>
            <Step state={live}>
              <h3>Show Primrow to your shoppers</h3>
              {plansUrl ? (
                <p className="detail">
                  {isByOperator
                    ? "Your store has no plan."
                    : "Your shoppers get Primrow as soon as your store has a plan. You can do all other steps before that."}{" "}
                  {canEdit && <PlansLink url={plansUrl}>Select a plan</PlansLink>}
                </p>
              ) : (
                <>
                  <p className="detail">
                    Add the products to your theme, and save it. Then open the{" "}
                    <a href={`https://${shop}/search`} target="_blank" rel="noreferrer">
                      search page of your shop
                    </a>{" "}
                    one time. A page in the theme editor or in the preview of a different theme does
                    not count.
                  </p>
                  <p className="detail">
                    Does your shop ask for a password? In the Shopify admin, open “Online Store” and
                    click “Preview store”. Then open the search page there.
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
              <p className="detail">
                A rule gives products their place in a collection or in a search. A synonym, a
                redirect or a filter also completes this step.
              </p>
              {canEdit && (
                <button type="button" onClick={() => open("merchandising")}>
                  Select a collection or a search
                </button>
              )}
            </Step>
            <Step state={orders} isHidden={cannotCount}>
              <h3>Count the orders</h3>
              <p className="detail">
                This step is optional. It tells you which orders come from a search. Shopify asks
                you for a permission.
              </p>
              {canEdit && (
                <button type="button" onClick={() => open("reports")}>
                  Go to the count
                </button>
              )}
            </Step>
          </ol>
        </section>
      )}
    </div>
  );
}
