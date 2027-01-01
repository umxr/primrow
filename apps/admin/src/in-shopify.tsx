import { useCallback, useEffect, useMemo, useState } from "react";
import { useCatalog } from "./catalog.tsx";
import { FirstSteps } from "./first-steps.tsx";
import { HelpLink } from "./help.tsx";
import { type Billing, isStoppedByPlan } from "./plan.tsx";
import { type AppBridge, type CallServer, callFromShopify, readSession } from "./server.ts";
import { Store } from "./store.tsx";
import type { AskPermission } from "./theme-order.tsx";

interface Connected {
  shop: string;
  needsSteps: boolean;
  /**
   * Only while the shoppers get no products because of the plan. It is from the opening, so that the page
   * does not move when the answer about the plan comes. This answer is newer, and replaces it.
   */
  stop?: Billing;
}

interface ConnectedStoreProps extends Connected {
  callServer: CallServer;
  hasSignIn: boolean;
  askPermission: AskPermission;
  changes: Record<string, number>;
}

function ConnectedStore({ shop, needsSteps, stop, changes, ...others }: ConnectedStoreProps) {
  const { callServer } = others;
  const { status, imports } = useCatalog(callServer);
  return (
    <>
      <p>Connected store: {shop}</p>
      <Store
        {...{ ...others, imports }}
        top={({ role, billing = stop, open }) => (
          <FirstSteps
            {...{ callServer, shop, role, open, status, changes, needsSteps }}
            stop={isStoppedByPlan(billing) ? billing : undefined}
          />
        )}
      />
    </>
  );
}

/** The page in a frame of the Shopify admin. */
export function InShopify({ shopify }: { shopify: AppBridge }) {
  const [result, setResult] = useState<Connected | { error: string }>();
  const [hasSignIn, setHasSignIn] = useState(false);
  /** The first steps must know what the person does in the views. */
  const [changes, setChanges] = useState<Record<string, number>>({});
  const callServer = useMemo<CallServer>(() => {
    const call = callFromShopify(shopify);
    return async (method, path, data) => {
      const answer = await call(method, path, data);
      if (method !== "GET") setChanges((all) => ({ ...all, [path]: (all[path] ?? 0) + 1 }));
      return answer as never;
    };
  }, [shopify]);
  const askPermission = useCallback(
    async (scopes: string[]) => (await shopify.scopes.request(scopes)).result === "granted-all",
    [shopify],
  );

  useEffect(() => {
    // Without an answer, the page only does not show the sign-in.
    readSession().then(
      (session) => setHasSignIn(session !== "off"),
      () => {},
    );
    callServer<Connected>("POST", "/shopify/session").then(setResult, (error: Error) =>
      setResult({ error: error.message }),
    );
  }, [callServer]);

  if (!result) return <p>Connecting your store…</p>;
  if ("error" in result)
    return (
      <>
        <p role="alert">Primrow is not connected. {result.error}</p>
        <p>
          <HelpLink about="Connect a store" part="shopify/#use-your-own-app" />
        </p>
      </>
    );
  return <ConnectedStore {...{ ...result, callServer, hasSignIn, askPermission, changes }} />;
}
