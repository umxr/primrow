import { useCallback, useEffect, useMemo, useState } from "react";
import { CatalogImport } from "./catalog.tsx";
import { type AppBridge, callFromShopify, readSession } from "./server.ts";
import { Store } from "./store.tsx";
import { ThemeSetup } from "./theme-setup.tsx";

/** The page in a frame of the Shopify admin. */
export function InShopify({ shopify }: { shopify: AppBridge }) {
  const [result, setResult] = useState<{ shop: string } | { error: string }>();
  const [hasSignIn, setHasSignIn] = useState(false);
  const callServer = useMemo(() => callFromShopify(shopify), [shopify]);
  const askPermission = useCallback(async () => {
    const { result } = await shopify.scopes.request(["write_products"]);
    return result === "granted-all";
  }, [shopify]);

  useEffect(() => {
    // Without an answer, the page only does not show the sign-in.
    readSession().then(
      (session) => setHasSignIn(session !== "off"),
      () => {},
    );
    callServer<{ shop: string }>("POST", "/shopify/session").then(
      ({ shop }) => setResult({ shop }),
      (error: Error) => setResult({ error: error.message }),
    );
  }, [callServer]);

  if (!result) return <p>Connecting your store…</p>;
  if ("error" in result) return <p role="alert">Primrow is not connected. {result.error}</p>;
  return (
    <>
      <p>Connected store: {result.shop}</p>
      <CatalogImport callServer={callServer} />
      <ThemeSetup callServer={callServer} shop={result.shop} />
      <Store {...{ callServer, hasSignIn, askPermission }} />
    </>
  );
}
