import { useEffect, useState } from "react";

interface Readiness {
  ready: boolean;
  dependencies: Record<string, "up" | "down">;
}

export function SystemStatus() {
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
    <ul className="facts">
      {Object.entries(status.dependencies).map(([name, state]) => (
        <li key={name}>
          {name}: {state}
        </li>
      ))}
    </ul>
  );
}
