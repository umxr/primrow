import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  askForLink,
  callFromSession,
  endSession,
  readSession,
  type Session,
  startSession,
} from "./server.ts";
import { Store } from "./store.tsx";

const LINK = "#sign-in=";
/** The browser remembers the store that the person selected. */
const SELECTED_STORE = "primrow-store";

/** Takes the token out of the address, so that no copy of the address contains it. */
function takeToken() {
  if (!location.hash.startsWith(LINK)) return undefined;
  const token = location.hash.slice(LINK.length);
  history.replaceState(null, "", location.pathname);
  return token;
}

function AskForLink() {
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(undefined);
    setError(undefined);
    const email = String(new FormData(event.currentTarget).get("email"));
    try {
      const { minutes } = await askForLink(email);
      setMessage(
        `If ${email} has access, a link is on its way. It operates one time, for ${minutes} minutes.`,
      );
    } catch (error) {
      setError((error as Error).message);
    }
  }

  return (
    <section aria-labelledby="sign-in">
      <h2 id="sign-in">Sign in</h2>
      <p>Primrow sends you a link by email. You need no password.</p>
      {error && <p role="alert">{error}</p>}
      <form onSubmit={send}>
        <label>
          Email <input name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        <button type="submit" className="main">
          Send the link
        </button>
      </form>
      <p role="status">{message}</p>
    </section>
  );
}

function SignedIn({ session, onEnd }: { session: Session; onEnd: () => void }) {
  const { email, stores } = session;
  const [selected, setSelected] = useState(() => localStorage.getItem(SELECTED_STORE));
  const storeId = (stores.find(({ id }) => id === selected) ?? stores[0])?.id;
  const callServer = useMemo(() => storeId && callFromSession(storeId, onEnd), [storeId, onEnd]);
  const [error, setError] = useState<string>();

  return (
    <>
      <div className="bar">
        {stores.length > 1 ? (
          <label>
            Store{" "}
            <select
              value={storeId}
              onChange={({ target }) => {
                localStorage.setItem(SELECTED_STORE, target.value);
                setSelected(target.value);
              }}
            >
              {stores.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span>{stores[0]?.name}</span>
        )}
        <span className="detail">{email}</span>
        <button
          type="button"
          onClick={() => endSession().then(onEnd, (error: Error) => setError(error.message))}
        >
          Sign out
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {callServer ? (
        <Store key={storeId} callServer={callServer} hasSignIn />
      ) : (
        <p>You have no access to a store now. Ask an owner of the store.</p>
      )}
    </>
  );
}

/** The page at the address of the server, without the Shopify admin. */
export function OutsideShopify() {
  const [session, setSession] = useState<Session | "none" | "off">();
  const [token, setToken] = useState<string>();
  const [error, setError] = useState<string>();

  const update = useCallback(() => {
    readSession().then(setSession, (error: Error) => setError(error.message));
  }, []);
  useEffect(update, [update]);
  useEffect(() => {
    const read = () => {
      const token = takeToken();
      if (token) setToken(token);
    };
    read();
    // The person can open the link in a tab that already shows this page.
    addEventListener("hashchange", read);
    return () => removeEventListener("hashchange", read);
  }, []);

  async function useLink(token: string) {
    setError(undefined);
    setToken(undefined);
    try {
      setSession(await startSession(token));
    } catch (error) {
      setError((error as Error).message);
    }
  }

  const alert = error && <p role="alert">{error}</p>;
  // Programs that examine an email open its links. Only a person selects a button.
  if (token) {
    return (
      <section aria-labelledby="sign-in">
        <h2 id="sign-in">Your link is ready</h2>
        <button type="button" className="main" onClick={() => useLink(token)}>
          Sign in
        </button>
      </section>
    );
  }
  if (!session) return alert ?? <p>Checking your access…</p>;
  if (session === "off") return <p>Open Primrow in the Shopify admin of your store.</p>;
  return (
    <>
      {alert}
      {session === "none" ? <AskForLink /> : <SignedIn session={session} onEnd={update} />}
    </>
  );
}
