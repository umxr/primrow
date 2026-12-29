import { useEffect, useState } from "react";

type State = "up" | "down";
type Dependencies = Record<"database" | "search", State>;

/** Tells only a problem, because a merchant can do nothing with the names of parts that operate. */
export function SystemStatus() {
  const [status, setStatus] = useState<Dependencies | "unreachable">();

  useEffect(() => {
    const controller = new AbortController();
    fetch("/readyz", { signal: controller.signal })
      .then((response) => response.json() as Promise<{ dependencies: Dependencies }>)
      .then(({ dependencies: { database, search } }) => setStatus({ database, search }))
      .catch(() => {
        if (!controller.signal.aborted) setStatus("unreachable");
      });
    return () => controller.abort();
  }, []);

  if (!status) return null;
  if (status === "unreachable") {
    return (
      <p role="alert">
        The server does not answer. Load this page again after some minutes. A Shopify theme shows
        the products of Shopify until the server operates again.
      </p>
    );
  }
  return (
    <>
      {status.search === "down" && (
        <p role="alert">
          The search engine of Primrow does not operate. Shoppers get no results from Primrow now. A
          Shopify theme shows the products of Shopify in that time.
        </p>
      )}
      {status.database === "down" && (
        <p role="alert">
          The database of Primrow does not operate. You cannot save your work now.
          {/* The server keeps what a search needs for one hour. See `checked-cache.ts`. */}
          {status.search === "up" && " Shoppers can search for one hour at most."}
        </p>
      )}
    </>
  );
}
