import { useCallback, useEffect, useRef, useState } from "react";
import { type CallServer, ServerError } from "./server.ts";
import { useLost } from "./unsaved.ts";

/** Asks the merchant for permissions of Shopify. Gives false after a refusal. */
export type AskPermission = (scopes: string[]) => Promise<boolean>;

interface CollectionOrder {
  id: string;
  state: "waiting" | "written" | "failed" | "ending";
  failure?: "not_permitted" | "refused" | "unavailable";
}
interface CollectionOrders {
  permitted: boolean;
  collections: CollectionOrder[];
}

const isOn = ({ state }: CollectionOrder) => state !== "ending";

/** When shoppers get a change of the rules. Primrow writes the order for a theme to Shopify later. */
export const timeOfChange = (isInTheme: boolean) =>
  isInTheme ? "usually in less than a minute" : "after 10 seconds at most";

/** Tells if a collection of the store has its order in the theme. */
export async function hasThemeOrder(callServer: CallServer): Promise<boolean> {
  try {
    const { collections } = await callServer<CollectionOrders>("GET", "/v1/collection-orders");
    return collections.some(isOn);
  } catch (error) {
    // This server has no connection to Shopify. Without an answer, the longer time is the safe one.
    return !(error instanceof ServerError && error.status === 501);
  }
}

/** The server needs some seconds to write an order. */
const READ_AGAIN_MS = 2000;
const READ_AGAIN_AFTER_FAILURE_MS = 10_000;
/** A permission can go away, and a different person can turn the order off. */
const READ_AGAIN_WHEN_WRITTEN_MS = 30_000;

/** A read without an answer must not stop the later ones. */
const LONGEST_READ_MS = 15_000;
const noAnswer = () =>
  new Promise<never>((_, reject) => {
    const error = new Error("The server does not answer. Try again later.");
    setTimeout(() => reject(error), LONGEST_READ_MS);
  });

/**
 * Reads the state again and again while this collection has our order, or gets it. The list of a search
 * has no collection.
 */
export function useOrder(callServer: CallServer, collectionId: string | undefined) {
  const [orders, setOrders] = useState<CollectionOrders | "none">();
  const [error, setError] = useState<string>();
  /** Each answer starts the next wait, also one that failed. */
  const [answers, setAnswers] = useState(0);
  /** Only the newest question counts, because an old answer can come late. */
  const newest = useRef(0);

  const read = useCallback(async () => {
    const number = ++newest.current;
    try {
      const question = callServer<CollectionOrders>("GET", "/v1/collection-orders");
      const answer = await Promise.race([question, noAnswer()]);
      if (number !== newest.current) return answer;
      setOrders(answer);
      setError(undefined);
      setAnswers(number);
      return answer;
    } catch (error) {
      if (number !== newest.current) return;
      // This server has no connection to Shopify.
      if (error instanceof ServerError && error.status === 501) return void setOrders("none");
      setError((error as Error).message);
      setAnswers(number);
    }
  }, [callServer]);

  useEffect(() => {
    if (!collectionId) return;
    void read();
    return () => {
      newest.current++;
    };
  }, [read, collectionId]);
  const order =
    orders !== "none" ? orders?.collections.find(({ id }) => id === collectionId) : undefined;
  const isMoving = order !== undefined && order.state !== "written" && !order.failure;
  const isSettled = order?.state === "written" && !error;
  const pause = isMoving
    ? READ_AGAIN_MS
    : isSettled
      ? READ_AGAIN_WHEN_WRITTEN_MS
      : READ_AGAIN_AFTER_FAILURE_MS;
  const isDone = orders === "none" || (!order && !error);
  useEffect(() => {
    if (isDone || answers === 0) return;
    const timer = setTimeout(read, pause);
    return () => clearTimeout(timer);
  }, [isDone, answers, read, pause]);

  return { orders, order, isInTheme: order !== undefined && isOn(order), error, read };
}

const STATES = { waiting: "starts…", written: "on", failed: "problem", ending: "stops…" };
const FAILURES = {
  not_permitted: "Primrow has no permission to change the order in Shopify.",
  refused: "Shopify refused the order. Primrow tries again.",
  unavailable: "Shopify does not answer. Primrow tries again.",
};

const END_NEEDS_PERMISSION = "It gives the old order back when it has the permission.";

interface ThemeOrderProps {
  callServer: CallServer;
  canEdit: boolean;
  /** Absent outside of the Shopify admin, because only Shopify can ask the merchant. */
  askPermission: AskPermission | undefined;
  collectionId: string;
  theme: ReturnType<typeof useOrder>;
  /** Tells about work that failed after the person selected a different list. */
  onLost: (message: string) => void;
}

/** Gives the collection page of the Shopify theme the order of the published rules, or stops it. */
export function ThemeOrder(props: ThemeOrderProps) {
  const { callServer, canEdit, askPermission, collectionId, theme, onLost } = props;
  const { orders, order, isInTheme, error: readError, read } = theme;
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  /** The person opens and closes it. Before that, only a problem opens it. */
  const [isOpen, setIsOpen] = useState<boolean>();
  const summary = useRef<HTMLElement>(null);
  const tellLost = useLost(onLost);

  if (orders === "none") return null;
  const { state, failure } = order ?? {};
  const isPermitted = orders?.permitted && failure !== "not_permitted";

  async function run(work: () => Promise<void>) {
    if (isBusy) return;
    setIsBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (error) {
      const { message } = error as Error;
      setError(message);
      tellLost(`Order in your Shopify theme: ${message}`);
    }
    await read();
    setIsBusy(false);
    // The button that the person used can go away. A person can also work at a different place now.
    const { activeElement, body } = document;
    if (activeElement === body || summary.current?.parentElement?.contains(activeElement)) {
      summary.current?.focus({ preventScroll: true });
    }
  }
  /** The answer can get lost after the server did the work. A 404 tells that the order is gone. */
  async function send(method: "PUT" | "DELETE") {
    try {
      await callServer(method, `/v1/collection-orders/${encodeURIComponent(collectionId)}`);
    } catch (error) {
      if (error instanceof ServerError && error.status !== 404) throw error;
      const now = await read();
      const found = now?.collections.find(({ id }) => id === collectionId);
      const isWanted = found !== undefined && isOn(found);
      if (!now || isWanted !== (method === "PUT")) throw error;
    }
  }
  /** Gives false when the merchant refused. */
  async function getPermission() {
    if (isPermitted || !askPermission) return true;
    return askPermission(["write_products"]).catch(() => {
      // The error of App Bridge is only a technical text.
      throw new Error("Shopify did not ask for the permission. Load this page again.");
    });
  }
  const turnOn = () =>
    run(async () => {
      if (!(await getPermission())) {
        throw new Error("Without this permission, nothing changes in Shopify.");
      }
      await send("PUT");
    });
  /** The server must know the wish of the merchant also without the permission. */
  const turnOff = () =>
    run(async () => {
      await send("DELETE");
      // After a refusal, the state tells that the server waits for the permission.
      if (isPermitted || !(await getPermission())) return;
      // The next try of the server can be late.
      await send("DELETE");
    });

  const mayAsk = isPermitted || askPermission !== undefined;
  const isEndWaiting = state === "ending" && failure === "not_permitted";
  const problem =
    error ??
    readError ??
    (failure && FAILURES[failure] + (isEndWaiting ? ` ${END_NEEDS_PERMISSION}` : ""));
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
      {isInTheme ? (
        <p className="detail">
          Primrow writes each change usually in less than a minute. It also puts products back that
          you move in Shopify. Turn this off before you uninstall the app, because Primrow cannot
          give the old order back after that.
        </p>
      ) : (
        !state && (
          <>
            <p className="detail">
              You need this only when your collection pages use the usual product list of your
              theme. Your theme shows the order that you selected in Shopify. Primrow can write the
              order of the published rules there. Shopify has one order for all markets, and it
              shows hidden products at the end.
            </p>
            <p className="detail">
              “Show this order in your theme” changes your shop immediately, without “Publish”.
              Before you uninstall the app, give the old order back, because Primrow cannot do it
              after that.
            </p>
          </>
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
            <button type="button" aria-disabled={isBusy} onClick={isInTheme ? turnOn : turnOff}>
              Give the permission
            </button>
          )}
          {isInTheme && (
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
