import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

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

const root = document.getElementById("root");
if (!root) throw new Error("The page has no #root element");

createRoot(root).render(
  <StrictMode>
    <main>
      <h1>Primrow</h1>
      <SystemStatus />
    </main>
  </StrictMode>,
);
