import { useEffect, useState } from "react";
import { readMethods } from "./server.ts";

const PROBLEM = "#sign-in-problem=";
/** The server adds one of these names to the address when the person comes back from Google. */
const PROBLEMS = new Map([
  ["failed", "The sign-in with Google did not operate. Try again."],
  ["busy", "Your network started too many sign-ins. Wait one minute, then try again."],
  ["stopped", "You stopped the sign-in with Google."],
  [
    "no-proof",
    "Google cannot prove that you own this address. Use the link by email to sign in with it.",
  ],
  ["no-access", "This Google account has no access. Ask an owner of the store to invite it."],
]);

/** Takes the problem out of the address, so that a reload does not show it again. */
export function takeProblem() {
  if (!location.hash.startsWith(PROBLEM)) return undefined;
  const problem = PROBLEMS.get(location.hash.slice(PROBLEM.length));
  history.replaceState(null, "", location.pathname);
  return problem;
}

/** The rules of Google for its name need this picture. */
const Logo = () => (
  <svg viewBox="0 0 48 48" aria-hidden="true">
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

/** Shows nothing on a server without the sign-in with Google. */
export function GoogleSignIn() {
  const [isOn, setIsOn] = useState(false);
  useEffect(() => {
    // Without an answer, the person can still use the link by email.
    readMethods().then(
      ({ google }) => setIsOn(google),
      () => {},
    );
  }, []);
  if (!isOn) return null;
  return (
    <>
      <p className="detail">Or use the Google account of your company, or Gmail.</p>
      <a className="button" href="/auth/google">
        <Logo /> Continue with Google
      </a>
    </>
  );
}
