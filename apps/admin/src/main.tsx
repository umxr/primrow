import { type ReactNode, StrictMode, useEffect, useState } from "react";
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

async function callServer<T>(shopify: AppBridge, method: string, path: string): Promise<T> {
  const send = async () =>
    fetch(path, { method, headers: { authorization: `Bearer ${await shopify.idToken()}` } });
  let response = await send();
  // App Bridge can give an ID token that expires on the way to the server.
  if (response.status === 401) response = await send();
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? "The server gave no answer.");
  return body;
}

interface ImportCount {
  imported: number;
  skipped: number;
}

interface ImportStatus {
  state: "running" | "done" | "failed";
  reason?: string;
  products: ImportCount;
  collections: ImportCount;
}

const IMPORT_POLL_MS = 2000;

/** What the merchant can do, for each reason that needs an action. */
const IMPORT_HELP: Record<string, ReactNode> = {
  bulk_access_denied: (
    <>
      Shopify does not let this app read the full catalog. The owner of the app must open the{" "}
      <a href="https://dev.shopify.com/dashboard" target="_blank" rel="noreferrer">
        Dev Dashboard
      </a>
      , go to Apps, select this app, then go to Settings and Access requests, and click “Enable bulk
      queries”. Then load this page again.
    </>
  ),
  access_denied:
    "This app does not have all the permissions that it needs. Accept the new permissions of the app, then load this page again.",
  no_access: "Shopify stopped the access of this app. Load this page again.",
  no_online_store:
    "Your store does not have the Online Store sales channel. Add it in Shopify, then load this page again.",
};

function describeCount({ imported, skipped }: ImportCount) {
  const count = imported.toLocaleString("en");
  return skipped === 0 ? count : `${count} (${skipped.toLocaleString("en")} skipped)`;
}

function CatalogImport({ shopify }: { shopify: AppBridge }) {
  const [status, setStatus] = useState<ImportStatus | "loading" | "unreachable">("loading");

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let isActive = true;
    const update = async () => {
      const next = await callServer<ImportStatus>(shopify, "GET", "/shopify/import").catch(
        () => "unreachable" as const,
      );
      if (!isActive) return;
      setStatus(next);
      const isEnd = next !== "unreachable" && next.state !== "running";
      if (!isEnd) timer = setTimeout(update, IMPORT_POLL_MS);
    };
    update();
    return () => {
      isActive = false;
      clearTimeout(timer);
    };
  }, [shopify]);

  if (status === "loading") return <p>Checking the import…</p>;
  if (status === "unreachable") {
    return <p role="alert">The progress of the import is not available now.</p>;
  }
  if (status.state === "failed") {
    return (
      <p role="alert">
        The import of your catalog stopped.{" "}
        {IMPORT_HELP[status.reason ?? ""] ?? "Load this page again to start a new import."}
      </p>
    );
  }
  return (
    <p>
      {status.state === "running"
        ? "Primrow imports your catalog. You can close this page."
        : "Your catalog is in Primrow."}{" "}
      Products: {describeCount(status.products)}. Collections: {describeCount(status.collections)}.
    </p>
  );
}

function ConnectedStore({ shopify }: { shopify: AppBridge }) {
  const [result, setResult] = useState<{ shop: string } | { error: string }>();

  useEffect(() => {
    callServer<{ shop: string }>(shopify, "POST", "/shopify/session").then(
      ({ shop }) => setResult({ shop }),
      (error: Error) => setResult({ error: error.message }),
    );
  }, [shopify]);

  if (!result) return <p>Connecting your store…</p>;
  if ("error" in result) return <p role="alert">Primrow is not connected. {result.error}</p>;
  return (
    <>
      <p>Connected store: {result.shop}</p>
      <CatalogImport shopify={shopify} />
    </>
  );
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
