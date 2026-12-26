import { useEffect, useMemo, useState } from "react";
import { CatalogImport } from "./catalog.tsx";
import { type AppBridge, callFromShopify, readSession } from "./server.ts";
import { Store } from "./store.tsx";

/** The page in a frame of the Shopify admin. */
export function InShopify({ shopify }: { shopify: AppBridge }) {
  const [result, setResult] = useState<{ shop: string; hasSignIn: boolean } | { error: string }>();
  const callServer = useMemo(() => callFromShopify(shopify), [shopify]);

  useEffect(() => {
    const hasSignIn = readSession().then(
      (session) => session !== "off",
      () => false,
    );
    callServer<{ shop: string }>("POST", "/shopify/session").then(
      async ({ shop }) => setResult({ shop, hasSignIn: await hasSignIn }),
      (error: Error) => setResult({ error: error.message }),
    );
  }, [callServer]);

  if (!result) return <p>Connecting your store…</p>;
  if ("error" in result) return <p role="alert">Primrow is not connected. {result.error}</p>;
  return (
    <>
      <p>Connected store: {result.shop}</p>
      <CatalogImport callServer={callServer} />
      <Store callServer={callServer} hasSignIn={result.hasSignIn} />
    </>
  );
}
