import { type FormEvent, type ReactNode, StrictMode, useEffect, useRef, useState } from "react";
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

async function callServer<T>(
  shopify: AppBridge,
  method: string,
  path: string,
  data?: object,
): Promise<T> {
  const send = async () =>
    fetch(path, {
      method,
      headers: {
        authorization: `Bearer ${await shopify.idToken()}`,
        ...(data && { "content-type": "application/json" }),
      },
      ...(data && { body: JSON.stringify(data) }),
    });
  let response = await send();
  // App Bridge can give an ID token that expires on the way to the server.
  if (response.status === 401) response = await send();
  if (response.status === 204) return undefined as T;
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

interface ApiKey {
  id: string;
  type: "public" | "secret";
  name: string;
  /** Absent for a secret key, except in the answer that makes it. */
  key?: string;
}

/** Outside the component, so that React calls it only when the element appears. */
const focusOn = (element: HTMLElement | null) => element?.focus();

function ApiKeys({ shopify }: { shopify: AppBridge }) {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [error, setError] = useState<string>();
  const [newSecret, setNewSecret] = useState<ApiKey>();
  /** The key that the merchant wants to delete. The second click deletes it. */
  const [selectedId, setSelectedId] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    callServer<{ keys: ApiKey[] }>(shopify, "GET", "/v1/keys").then(
      ({ keys }) => setKeys(keys),
      (error: Error) => setError(error.message),
    );
  }, [shopify]);

  async function run(work: () => Promise<void>) {
    if (isBusy) return;
    setIsBusy(true);
    setError(undefined);
    await work().catch((error: Error) => setError(error.message));
    setIsBusy(false);
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    run(async () => {
      const data = Object.fromEntries(new FormData(form));
      const created = await callServer<ApiKey>(shopify, "POST", "/v1/keys", data);
      form.reset();
      const { key: _, ...withoutKey } = created;
      const isSecret = created.type === "secret";
      setKeys((keys) => [...keys, isSecret ? withoutKey : created]);
      if (isSecret) setNewSecret(created);
    });
  }

  function remove({ id }: ApiKey) {
    if (selectedId !== id) return setSelectedId(id);
    run(async () => {
      await callServer(shopify, "DELETE", `/v1/keys/${id}`);
      // A person who had the key can have made more keys, and the merchant must see them.
      setKeys((await callServer<{ keys: ApiKey[] }>(shopify, "GET", "/v1/keys")).keys);
      // The button with the focus goes away.
      heading.current?.focus();
    });
  }

  return (
    <section aria-labelledby="keys">
      <h2 id="keys" ref={heading} tabIndex={-1}>
        API keys
      </h2>
      {error && <p role="alert">{error}</p>}
      <ul>
        {keys.map((key) => (
          <li key={key.id}>
            {key.name} ({key.type}) {key.key && <code>{key.key}</code>}{" "}
            <button type="button" onClick={() => remove(key)}>
              {selectedId === key.id ? "Confirm: delete" : "Delete"} “{key.name}”
            </button>
            {selectedId === key.id && (
              <>
                {" "}
                <button type="button" onClick={() => setSelectedId(undefined)}>
                  Keep it
                </button>
                <span role="status"> All pages and servers with this key lose their access.</span>
              </>
            )}
          </li>
        ))}
      </ul>
      {newSecret ? (
        <>
          <p role="alert">
            Save this secret key now, because Primrow cannot show it again. Keep it on your server.
            A person who has it can change the keys of your store.
          </p>
          <label>
            Secret key “{newSecret.name}”{" "}
            <input
              ref={focusOn}
              readOnly
              size={40}
              value={newSecret.key}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>{" "}
          <button
            type="button"
            onClick={() => {
              setNewSecret(undefined);
              heading.current?.focus();
            }}
          >
            I saved the key
          </button>
        </>
      ) : (
        <form onSubmit={create}>
          <label>
            Name <input name="name" required maxLength={100} />
          </label>{" "}
          <label>
            Type{" "}
            <select name="type">
              <option value="public">Public, for the pages of your storefront</option>
              <option value="secret">Secret, only for your server</option>
            </select>
          </label>{" "}
          <button type="submit">Create key</button>
        </form>
      )}
    </section>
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
      <ApiKeys shopify={shopify} />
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
