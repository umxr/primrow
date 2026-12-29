import { useEffect, useState } from "react";

type State = "up" | "down";
type Dependencies = Record<"database" | "search", State>;

/** The server examines each part for some seconds at most. */
const LONGEST_READ_MS = 10_000;
const READ_AGAIN_MS = 30_000;

/** Tells only a problem, because a merchant can do nothing with the names of parts that operate. */
export function SystemStatus() {
  const [status, setStatus] = useState<Dependencies | "unreachable">();

  useEffect(() => {
    let isActive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      let next: Dependencies | "unreachable" = "unreachable";
      try {
        const response = await fetch("/readyz", { signal: AbortSignal.timeout(LONGEST_READ_MS) });
        const { dependencies } = (await response.json()) as { dependencies: Dependencies };
        next = { database: dependencies.database, search: dependencies.search };
      } catch {
        // The server gave no answer, or a different program answered.
      }
      if (!isActive) return;
      setStatus(next);
      // A page can stay open all day, so it asks again only while there is a problem.
      const isGood = next !== "unreachable" && next.database !== "down" && next.search !== "down";
      if (!isGood) timer = setTimeout(read, READ_AGAIN_MS);
    }
    void read();
    return () => {
      isActive = false;
      clearTimeout(timer);
    };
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
