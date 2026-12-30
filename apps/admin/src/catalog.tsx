import { type ReactNode, useEffect, useState } from "react";
import type { CallServer } from "./server.ts";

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
/**
 * The search index gets the last products approximately 1 second after the import. The last read is
 * for a server with much work.
 */
const READS_AFTER_IMPORT_MS = [0, 3000, 10_000];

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

export type CatalogStatus = ImportStatus | "loading" | "unreachable";

/**
 * Asks again until the import ends. `imports` changes when it ends while the page is open, because
 * all that the page read before is then old. It changes again when the search index has all products.
 */
export function useCatalog(callServer: CallServer) {
  const [status, setStatus] = useState<CatalogStatus>("loading");
  const [imports, setImports] = useState(0);

  useEffect(() => {
    let timers: ReturnType<typeof setTimeout>[] = [];
    let isActive = true;
    let isFirst = true;
    const update = async () => {
      const next = await callServer<ImportStatus>("GET", "/shopify/import").catch(
        () => "unreachable" as const,
      );
      if (!isActive) return;
      setStatus(next);
      const isEnd = next !== "unreachable" && next.state !== "running";
      if (!isEnd) timers = [setTimeout(update, IMPORT_POLL_MS)];
      else if (!isFirst) {
        const readAgain = () => setImports((count) => count + 1);
        timers = READS_AFTER_IMPORT_MS.map((ms) => setTimeout(readAgain, ms));
      }
      isFirst = false;
    };
    update();
    return () => {
      isActive = false;
      for (const timer of timers) clearTimeout(timer);
    };
  }, [callServer]);

  return { status, imports };
}

export function CatalogImport({ status }: { status: CatalogStatus }) {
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
