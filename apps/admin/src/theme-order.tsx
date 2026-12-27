import { useCallback, useEffect, useRef, useState } from "react";
import { type CallServer, ServerError } from "./server.ts";

/** Asks the merchant for the permission to change collections. Gives false after a refusal. */
export type AskPermission = () => Promise<boolean>;

interface CollectionOrder {
  id: string;
  state: "waiting" | "written" | "failed" | "ending";
  failure?: "not_permitted" | "refused" | "unavailable";
}
interface CollectionOrders {
  permitted: boolean;
  collections: CollectionOrder[];
}

/** The server needs some seconds to write an order. */
const READ_AGAIN_MS = 2000;
const READ_AGAIN_AFTER_FAILURE_MS = 10_000;

/** Reads the state again while the server works on the order of this collection. */
function useOrder(callServer: CallServer, collectionId: string) {
  const [orders, setOrders] = useState<CollectionOrders | "none">();
  const [error, setError] = useState<string>();
  /** Only the newest question counts, because an old answer can come late. */
  const newest = useRef(0);

  const read = useCallback(async () => {
    const number = ++newest.current;
    try {
      const answer = await callServer<CollectionOrders>("GET", "/v1/collection-orders");
      if (number !== newest.current) return;
      setOrders(answer);
      setError(undefined);
    } catch (error) {
      if (number !== newest.current) return;
      // This server has no connection to Shopify.
      if (error instanceof ServerError && error.status === 503) setOrders("none");
      else setError((error as Error).message);
    }
  }, [callServer]);

  useEffect(() => {
    void read();
    return () => {
      newest.current++;
    };
  }, [read]);
  const order =
    orders !== "none" ? orders?.collections.find(({ id }) => id === collectionId) : undefined;
  const isMoving = order !== undefined && order.state !== "written";
  const pause = order?.failure ? READ_AGAIN_AFTER_FAILURE_MS : READ_AGAIN_MS;
  useEffect(() => {
    // Each answer is a new object, and starts the next wait.
    if (!isMoving || !orders) return;
    const timer = setTimeout(read, pause);
    return () => clearTimeout(timer);
  }, [isMoving, orders, read, pause]);

  return { orders, order, error, read };
}

const STATES = { waiting: "starts…", written: "on", failed: "problem", ending: "stops…" };
const FAILURES = {
  not_permitted: "Primrow has no permission to change the order in Shopify.",
  refused: "Shopify refused the order. Primrow tries again.",
  unavailable: "Shopify does not answer. Primrow tries again.",
};

interface ThemeOrderProps {
  callServer: CallServer;
  canEdit: boolean;
  /** Absent outside of the Shopify admin, because only Shopify can ask the merchant. */
  askPermission: AskPermission | undefined;
  collectionId: string;
}

/** Gives the collection page of the Shopify theme the order of the published rules, or stops it. */
export function ThemeOrder(props: ThemeOrderProps) {
  const { callServer, canEdit, askPermission, collectionId } = props;
  const { orders, order, error: readError, read } = useOrder(callServer, collectionId);
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  /** The person opens and closes it. Before that, only a problem opens it. */
  const [isOpen, setIsOpen] = useState<boolean>();
  const summary = useRef<HTMLElement>(null);

  if (orders === "none") return null;
  const { state, failure } = order ?? {};
  const isPermitted = orders?.permitted && failure !== "not_permitted";
  const isOn = state !== undefined && state !== "ending";

  async function run(work: () => Promise<void>) {
    if (isBusy) return;
    setIsBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (error) {
      setError((error as Error).message);
    }
    await read();
    setIsBusy(false);
    // The button that the person used can go away.
    summary.current?.focus({ preventScroll: true });
  }
  const path = `/v1/collection-orders/${encodeURIComponent(collectionId)}`;
  const change = (method: "PUT" | "DELETE") =>
    run(async () => {
      if (!isPermitted && askPermission && !(await askPermission())) {
        throw new Error("Without this permission, nothing changes in Shopify.");
      }
      await callServer(method, path);
    });
  const turnOn = () => change("PUT");
  const turnOff = () => change("DELETE");

  const mayAsk = isPermitted || askPermission !== undefined;
  const problem = error ?? readError ?? (failure && FAILURES[failure]);
  return (
    <details
      aria-labelledby="theme-order"
      open={isOpen ?? problem !== undefined}
      onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}
    >
      <summary id="theme-order" ref={summary}>
        Order in your Shopify theme
        {orders && `: ${failure ? "problem" : state ? STATES[state] : "off"}`}
      </summary>
      {problem && <p role="alert">{problem}</p>}
      <p role="status">
        {state === "waiting" && "Primrow writes the order to Shopify…"}
        {state === "written" && "Your theme shows the order of the published rules."}
        {state === "ending" && !failure && "Primrow gives the old order back to Shopify…"}
      </p>
      {isOn ? (
        <p className="detail">
          Primrow writes each change usually in less than a minute. It also puts products back that
          you move in Shopify. Turn this off before you uninstall the app, because Primrow cannot
          give the old order back after that.
        </p>
      ) : (
        !state && (
          <p className="detail">
            Your theme shows the order that you selected in Shopify. Primrow can write the order of
            the published rules there. Shopify has one order for all markets, and it shows hidden
            products at the end.
          </p>
        )
      )}
      {canEdit && orders && !mayAsk && (
        <p className="note">
          Open Primrow in the Shopify admin to give it the permission to change this order.
        </p>
      )}
      {canEdit && (
        <div className="buttons">
          {failure === "not_permitted" && askPermission && (
            <button type="button" aria-disabled={isBusy} onClick={isOn ? turnOn : turnOff}>
              Give the permission
            </button>
          )}
          {isOn && (
            <button type="button" aria-disabled={isBusy} onClick={turnOff}>
              Give the old order back
            </button>
          )}
          {orders && !state && mayAsk && (
            <button type="button" aria-disabled={isBusy} onClick={turnOn}>
              Show this order in your theme
            </button>
          )}
        </div>
      )}
    </details>
  );
}
