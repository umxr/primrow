import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

declare global {
  interface Window {
    /** App Bridge. The server adds it only when the page opens in the Shopify admin. */
    shopify?: { idToken(): Promise<string> };
  }
}

type AppBridge = NonNullable<Window["shopify"]>;

interface Readiness {
  ready: boolean;
  dependencies: Record<string, "up" | "down">;
}

function SystemStatus() {
  const [status, setStatus] = useState<Readiness | "loading" | "unreachable">("loading");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/readyz", { signal: controller.signal })
      .then((response) => response.json() as Promise<Readiness>)
      .then(setStatus)
      .catch(() => {
        if (!controller.signal.aborted) setStatus("unreachable");
      });
    return () => controller.abort();
  }, []);

  if (status === "loading") return <p>Checking the system…</p>;
  if (status === "unreachable") return <p role="alert">The server does not answer.</p>;
  return (
    <ul>
      {Object.entries(status.dependencies).map(([name, state]) => (
        <li key={name}>
          {name}: {state}
        </li>
      ))}
    </ul>
  );
}

async function connectStore(shopify: AppBridge): Promise<string> {
  const send = async () =>
    fetch("/shopify/session", {
      method: "POST",
      headers: { authorization: `Bearer ${await shopify.idToken()}` },
    });
  let response = await send();
  // App Bridge can give an ID token that expires on the way to the server.
  if (response.status === 401) response = await send();
  const body = (await response.json()) as { shop?: string; error?: string };
  if (!response.ok || !body.shop) throw new Error(body.error ?? "The server gave no store.");
  return body.shop;
}

function ConnectedStore({ shopify }: { shopify: AppBridge }) {
  const [result, setResult] = useState<{ shop: string } | { error: string }>();

  useEffect(() => {
    connectStore(shopify).then(
      (shop) => setResult({ shop }),
      (error: Error) => setResult({ error: error.message }),
    );
  }, [shopify]);

  if (!result) return <p>Connecting your store…</p>;
  if ("error" in result) return <p role="alert">Primrow is not connected. {result.error}</p>;
  return <p>Connected store: {result.shop}</p>;
}

const root = document.getElementById("root");
if (!root) throw new Error("The page has no #root element");

createRoot(root).render(
  <StrictMode>
    <main>
      <h1>Primrow</h1>
      {window.shopify && <ConnectedStore shopify={window.shopify} />}
      <SystemStatus />
    </main>
  </StrictMode>,
);
