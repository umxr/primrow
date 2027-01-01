import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { DELETED_COLLECTION, type NamedCollection, readTitles } from "./collections.tsx";
import { type CallServer, ServerError } from "./server.ts";
import { allSaved, askBeforeClose, useLost } from "./unsaved.ts";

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

/** A server without a connection to Shopify has none. Without an answer, the page does not know them. */
export type KeptOrders = CollectionOrders | "none" | "unknown";

/**
 * Why the shoppers get no products from Primrow now. With both reasons, it is the operator, because a plan
 * then changes nothing. A note above the views tells it.
 */
export const StoppedBy = createContext<"operator" | "plan" | undefined>(undefined);
export const useTimeOfChange = (orders: KeptOrders | undefined) =>
  useContext(StoppedBy) ? "when Primrow is on for your store." : timeOfChange(orders);

/** When shoppers get a change of the rules. Primrow writes the order for a theme to Shopify later. */
function timeOfChange(orders: KeptOrders | undefined): string {
  const { permitted = true, collections = [] } = typeof orders === "object" ? orders : {};
  // The server knows a failure only after it tried to write, but it knows the permission before.
  const hasProblem = ({ failure }: CollectionOrder) => !permitted || failure !== undefined;
  const isLate =
    orders === "unknown" || collections.some((order) => isOn(order) && !hasProblem(order));
  return [
    "after 10 seconds at most.",
    isLate && "A collection with its order in your theme usually needs less than a minute.",
    collections.some(hasProblem) &&
      "Primrow cannot write the order of a collection to your theme now, so this collection does not change there until the problem is gone.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The server needs some seconds to write an order. */
const READ_AGAIN_MS = 2000;
const READ_AGAIN_AFTER_FAILURE_MS = 10_000;
/** A permission can go away, and a different person can turn the order off. */
const READ_AGAIN_WHEN_WRITTEN_MS = 30_000;

/** A request without an answer must not stop the later ones. */
const LONGEST_WAIT_MS = 15_000;
const noAnswer = () =>
  new Promise<never>((_, reject) => {
    const error = new Error("The server does not answer. Try again later.");
    setTimeout(() => reject(error), LONGEST_WAIT_MS);
  });

const readOrders = (callServer: CallServer) =>
  Promise.race([callServer<CollectionOrders>("GET", "/v1/collection-orders"), noAnswer()]);
const hasNoShopify = (error: unknown) => error instanceof ServerError && error.status === 501;

/** Reads the state one time, for `timeOfChange`. */
export const readKeptOrders = (callServer: CallServer): Promise<KeptOrders> =>
  readOrders(callServer).catch((error) => (hasNoShopify(error) ? "none" : "unknown"));

/**
 * Reads the state again and again while this collection has our order, or gets it. A view without a
 * collection needs the state only for the time after a publication, so it reads one time then. A view
 * that names all collections with our order needs the state of each one.
 */
export function useOrder(
  callServer: CallServer,
  collectionId: string | undefined,
  isPublished: boolean,
  namesAll = false,
) {
  const [orders, setOrders] = useState<CollectionOrders | "none">();
  const [error, setError] = useState<string>();
  /** Each answer starts the next wait, also one that failed. */
  const [answers, setAnswers] = useState(0);
  /** Only the newest question counts, because an old answer can come late. */
  const newest = useRef(0);

  const read = useCallback(async () => {
    const number = ++newest.current;
    try {
      const answer = await readOrders(callServer);
      if (number !== newest.current) return answer;
      setOrders(answer);
      setError(undefined);
      setAnswers(number);
      return answer;
    } catch (error) {
      if (number !== newest.current) return;
      if (hasNoShopify(error)) return void setOrders("none");
      setError((error as Error).message);
      setAnswers(number);
    }
  }, [callServer]);

  const isNeeded = namesAll || collectionId !== undefined || isPublished;
  useEffect(() => {
    if (!isNeeded) return;
    let isOpen = true;
    // The person can turn an order on and open this view before the server has the order.
    void allSaved().then(() => {
      if (isOpen) void read();
    });
    return () => {
      isOpen = false;
      newest.current++;
    };
    // `isPublished`: a different person can start an order before this person publishes.
  }, [read, isNeeded, collectionId, isPublished]);
  const all = orders !== "none" ? (orders?.collections ?? []) : [];
  const order = all.find(({ id }) => id === collectionId);
  const watched = namesAll ? all : all.filter(({ id }) => id === collectionId);
  const isMoving = watched.some(({ state, failure }) => state !== "written" && !failure);
  const isSettled = watched.every(({ state }) => state === "written") && !error;
  const pause = isMoving
    ? READ_AGAIN_MS
    : isSettled
      ? READ_AGAIN_WHEN_WRITTEN_MS
      : READ_AGAIN_AFTER_FAILURE_MS;
  const isWatching = namesAll || collectionId !== undefined;
  const isDone = orders === "none" || !isWatching || (watched.length === 0 && !error);
  useEffect(() => {
    if (isDone || answers === 0) return;
    const timer = setTimeout(read, pause);
    return () => clearTimeout(timer);
  }, [isDone, answers, read, pause]);

  const time = useTimeOfChange(orders ?? (error ? "unknown" : undefined));
  return { orders, order, time, error, read };
}

const STATES = { waiting: "starts…", written: "on", failed: "problem", ending: "stops…" };
const FAILURES = {
  not_permitted: "Primrow has no permission to change the order in Shopify.",
  refused: "Shopify refused the order. Primrow tries again.",
  unavailable: "Shopify does not answer. Primrow tries again.",
};

const END_NEEDS_PERMISSION = "It gives the old order back when it has the permission.";

interface SortedCollectionsProps {
  callServer: CallServer;
  canEdit: boolean;
  onSelect: (collection: NamedCollection) => void;
  theme: ReturnType<typeof useOrder>;
}

/**
 * A merchant must give each old order back before they uninstall the app, so this part names the
 * collections. It also shows 0, because the merchant needs this answer. A wrong 0 is the worst fault:
 * the merchant then leaves, and nobody can give the order back.
 */
export function SortedCollections(props: SortedCollectionsProps) {
  const { callServer, canEdit, onSelect, theme } = props;
  const { orders, error, read } = theme;
  /** `ids` tells the collections that the page asked for, because a new one can come later. */
  const [titles, setTitles] = useState<{ ids: string; found?: Map<string, string> }>();
  const [isOpen, setIsOpen] = useState(false);
  const collections = typeof orders === "object" ? orders.collections : [];
  const ids = JSON.stringify(collections.map(({ id }) => id));
  // The number must not wait for the names, so they are a different request.
  useEffect(() => {
    if (!isOpen || ids === "[]") return;
    let isNewest = true;
    readTitles(callServer, JSON.parse(ids)).then(
      (found) => isNewest && setTitles({ ids, found }),
      () => isNewest && setTitles({ ids }),
    );
    return () => {
      isNewest = false;
    };
  }, [callServer, ids, isOpen]);

  if (orders === "none" || (!orders && !error)) return null;
  const { ids: known, found } = titles ?? {};
  const titleOf = (id: string) => found?.get(id) ?? (known === ids ? DELETED_COLLECTION : "…");
  const named = collections
    .map((order) => ({ ...order, title: titleOf(order.id) }))
    .sort((a, b) => a.title.localeCompare(b.title));
  /** A different person can change the collections while this part is closed. */
  function toggle(isOpen: boolean) {
    setIsOpen(isOpen);
    if (isOpen) void read();
  }
  return (
    <details
      aria-labelledby="sorted-collections"
      onToggle={({ currentTarget }) => toggle(currentTarget.open)}
    >
      <summary id="sorted-collections">
        Collections that Primrow sorts in your theme: {error ? "not known" : collections.length}
      </summary>
      {error && (
        <p className="detail">
          {collections.length > 0
            ? "This list can be old, because the server does not answer now. The page asks again."
            : "The server does not tell them now. The page asks again."}
        </p>
      )}
      {!error && collections.length === 0 && (
        <p className="detail">Each collection has the order that you selected in Shopify.</p>
      )}
      {canEdit && collections.length > 0 && (
        <p className="detail">
          Before you uninstall the app, select each collection, open “Order in your Shopify theme”
          and click “Give the old order back”. Primrow cannot do it after that.
        </p>
      )}
      {collections.length > 0 && !found && (
        <p className="detail">
          {titles ? "The names are not available now. Load this page again." : "Reading the names…"}
        </p>
      )}
      {found && named.length > 0 && (
        <ul className="results" aria-label="Collections that Primrow sorts">
          {named.map(({ id, title, state }) => (
            <li key={id}>
              <button type="button" onClick={() => onSelect({ id, title })}>
                {title}
                {state !== "written" && <span className="detail"> {STATES[state]}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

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
  const { orders, order, error: readError, read } = theme;
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  /** The person opens and closes it. Before that, only a problem opens it. */
  const [isOpen, setIsOpen] = useState<boolean>();
  const summary = useRef<HTMLElement>(null);
  const tellLost = useLost(onLost);

  if (orders === "none") return null;
  const state = order?.state;
  // The server knows the lost permission before it tries to write, as in `timeOfChange`.
  const isBlocked = state === "written" && !orders?.permitted;
  const failure = order?.failure ?? (isBlocked ? "not_permitted" : undefined);
  const isInTheme = order !== undefined && isOn(order);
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
    const isDone = askBeforeClose();
    try {
      const path = `/v1/collection-orders/${encodeURIComponent(collectionId)}`;
      await Promise.race([callServer(method, path), noAnswer()]);
    } catch (error) {
      if (error instanceof ServerError && error.status !== 404) throw error;
      const now = await read();
      const found = now?.collections.find(({ id }) => id === collectionId);
      const isWanted = found !== undefined && isOn(found);
      if (!now || isWanted !== (method === "PUT")) throw error;
    } finally {
      isDone();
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
  const canTurnOn = canEdit && orders && !state && mayAsk;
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
        {state === "written" && !failure && "Your theme shows the order of the published rules."}
        {state === "ending" && !failure && "Primrow gives the old order back to Shopify…"}
      </p>
      {isInTheme ? (
        <>
          {isPermitted && !failure && (
            <p className="detail">
              Primrow writes each change usually in less than a minute. It also puts products back
              that you move in Shopify.
            </p>
          )}
          {canEdit && (
            <p className="detail">
              Turn this off before you uninstall the app, because Primrow cannot give the old order
              back after that.
            </p>
          )}
        </>
      ) : (
        !state && (
          <>
            <p className="detail">
              You need this only when your collection pages use the usual product list of your
              theme. Your theme shows the order that you selected in Shopify. Primrow can write the
              order of the published rules there. Shopify has one order for all markets, and it
              shows hidden products at the end.
            </p>
            {canTurnOn && (
              <p className="detail">
                “Show this order in your theme” changes your shop immediately, without “Publish”.
                Before you uninstall the app, give the old order back, because Primrow cannot do it
                after that.
              </p>
            )}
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
          {canTurnOn && (
            <button type="button" aria-disabled={isBusy} onClick={turnOn}>
              Show this order in your theme
            </button>
          )}
        </div>
      )}
    </details>
  );
}
