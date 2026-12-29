import { useCallback, useEffect, useState } from "react";
import { type CallServer, ServerError } from "./server.ts";
import type { AskPermission } from "./theme-order.tsx";
import { useLost } from "./unsaved.ts";

/** "none": this server has no connection to Shopify. */
type State = "on" | "waiting" | "off" | "none";
const STATES = { on: "on", waiting: "starts…", off: "off" };

const PATH = "/v1/order-tracking";
const SCOPES = ["write_pixels", "read_customer_events"];

export interface OrderTrackingProps {
  callServer: CallServer;
  canEdit: boolean;
  /** Absent outside of the Shopify admin, because only Shopify can ask the merchant. */
  askPermission: AskPermission | undefined;
  /** Tells about work that failed after the person opened a different view. */
  onLost: (message: string) => void;
}

/** Turns on or off that a Shopify theme tells the cart and the orders. */
export function OrderTracking({ callServer, canEdit, askPermission, onLost }: OrderTrackingProps) {
  const [state, setState] = useState<State>();
  const [error, setError] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const tellLost = useLost(onLost);

  const read = useCallback(async () => {
    try {
      setState((await callServer<{ state: State }>("GET", PATH)).state);
    } catch (error) {
      if (error instanceof ServerError && error.status === 501) setState("none");
      // The reason why the click did nothing is more important.
      else setError((earlier) => earlier ?? (error as Error).message);
    }
  }, [callServer]);
  useEffect(() => {
    void read();
  }, [read]);

  async function run(work: () => Promise<unknown>) {
    if (isBusy) return;
    setIsBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (error) {
      const { message } = error as Error;
      setError(message);
      tellLost(`Cart and orders: ${message}`);
    }
    await read();
    setIsBusy(false);
  }
  const turnOn = () =>
    run(async () => {
      const isGiven = await askPermission?.(SCOPES).catch(() => {
        // The error of App Bridge is only a technical text.
        throw new Error("Shopify did not ask for the permission. Load this page again.");
      });
      if (!isGiven) throw new Error("Without this permission, Primrow cannot count the orders.");
      await callServer("PUT", PATH);
    });
  const turnOff = () => run(() => callServer("DELETE", PATH));

  if (state === "none") return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: A section is a card, and this is a part of one.
    <div role="group" aria-labelledby="order-tracking">
      <h3 id="order-tracking">
        Cart and orders of your Shopify theme{state && `: ${STATES[state]}`}
      </h3>
      {error && <p role="alert">{error}</p>}
      {state === "off" && (
        <p className="detail">
          Your theme tells Primrow only the searches and the clicks, so the numbers for the cart,
          the orders and the revenue stay at zero. To count them, Primrow needs a permission of
          Shopify. The dialog of Shopify names all data that such an app can read, for example the
          IP address. Primrow keeps only the products, their number, the price that the shopper
          paid, the time, the market and a random number for the visit. It does not keep a name, an
          address or the number of an order.
        </p>
      )}
      {state === "waiting" && (
        <p className="detail">
          Primrow connects the cart and the orders in some minutes. Your theme needs an API key for
          this. If the store already has 50 keys, delete one that you do not use.
        </p>
      )}
      {state === "on" && (
        <p className="detail">
          Primrow counts the cart and the orders of the shoppers who used the search in the 30
          minutes before. An order needs a click from a search or a suggestion on the same product.
        </p>
      )}
      {canEdit && state === "off" && !askPermission && (
        <p className="note">Open Primrow in the Shopify admin to give it the permission.</p>
      )}
      {canEdit && state && (
        <div className="buttons">
          {state === "off" ? (
            askPermission && (
              <button type="button" aria-disabled={isBusy} onClick={turnOn}>
                Count the cart and the orders
              </button>
            )
          ) : (
            <button type="button" aria-disabled={isBusy} onClick={turnOff}>
              Stop the count
            </button>
          )}
        </div>
      )}
    </div>
  );
}
