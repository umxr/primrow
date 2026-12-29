import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { focusOn } from "./focus.ts";
import { GoogleSignIn, takeProblem } from "./google.tsx";
import {
  askForLink,
  callFromSession,
  endSession,
  readSession,
  ServerError,
  type Session,
  startSession,
} from "./server.ts";
import { Store } from "./store.tsx";
import { mayLeave } from "./unsaved.ts";

const LINK = "#sign-in=";
/** The browser remembers the store that the person selected. */
const SELECTED_STORE = "primrow-store";

/** Takes the token out of the address, so that a copy of the address does not contain it. */
function takeToken() {
  if (!location.hash.startsWith(LINK)) return undefined;
  const token = location.hash.slice(LINK.length);
  history.replaceState(null, "", location.pathname);
  return token;
}

function AskForLink({ onAsk }: { onAsk: () => void }) {
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(undefined);
    setError(undefined);
    onAsk();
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
          Email{" "}
          <input
            ref={focusOn}
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={254}
          />
        </label>
        <button type="submit" className="main">
          Send the link
        </button>
      </form>
      <p role="status">{message}</p>
      <GoogleSignIn />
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
                if (!mayLeave()) return;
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
        <span className="detail" tabIndex={-1} ref={focusOn}>
          {email}
        </span>
        <button
          type="button"
          onClick={() => {
            if (mayLeave()) endSession().then(onEnd, (error: Error) => setError(error.message));
          }}
        >
          Sign out
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {callServer && <Store key={`${email} ${storeId}`} callServer={callServer} hasSignIn />}
    </>
  );
}

/** The page at the address of the server, without the Shopify admin. */
export function OutsideShopify() {
  const [session, setSession] = useState<Session | "none" | "off">();
  const [token, setToken] = useState<string>();
  const [error, setError] = useState<string>();
  /** Only the newest question about the session counts, because an old answer can come late. */
  const newest = useRef(0);

  /** Gives false when the server refused the newest question, or gave no answer to it. */
  const show = useCallback(async (question: Promise<Session | "none" | "off">) => {
    const number = ++newest.current;
    try {
      const answer = await question;
      if (number === newest.current) setSession(answer);
      return true;
    } catch (error) {
      if (number !== newest.current) return true;
      setError((error as Error).message);
      // The merchant removed the app. The person can sign in for a different store.
      if (error instanceof ServerError && error.status === 403) setSession("none");
      return false;
    }
  }, []);
  const update = useCallback(() => void show(readSession()), [show]);
  useEffect(update, [update]);
  const signOut = useCallback(() => {
    setError(undefined);
    update();
  }, [update]);
  useEffect(() => {
    const read = () => {
      const token = takeToken();
      // The person can also use the link in a different tab, and then go on here.
      if (token && mayLeave()) setToken(token);
      const problem = takeProblem();
      if (problem) setError(problem);
    };
    read();
    // The person can open the link in a tab that already shows this page.
    addEventListener("hashchange", read);
    return () => removeEventListener("hashchange", read);
  }, []);

  async function useLink(token: string) {
    setError(undefined);
    setToken(undefined);
    // The earlier session can be at its end, and its page would then hide the answer for the link.
    setSession(undefined);
    // After a refusal, an earlier session can still be there. The page also ignored its late answer.
    if ((await show(startSession(token))) || (await show(readSession()))) return;
    // Without an answer, the person can still ask for a link.
    setSession((now) => now ?? "none");
  }

  const alert = error && <p role="alert">{error}</p>;
  // Programs that examine an email open its links. Only a person selects a button.
  if (token) {
    return (
      <section aria-labelledby="sign-in">
        <h2 id="sign-in">Your link is ready</h2>
        <button ref={focusOn} type="button" className="main" onClick={() => void useLink(token)}>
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
      {session === "none" ? (
        <AskForLink onAsk={() => setError(undefined)} />
      ) : (
        <SignedIn session={session} onEnd={signOut} />
      )}
    </>
  );
}
