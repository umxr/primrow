import { useCallback, useEffect, useState } from "react";
import { ApiKeys } from "./keys.tsx";
import { People, type Person } from "./people.tsx";
import type { CallServer } from "./server.ts";

/** What a person sees of a store, in the Shopify admin and outside of it. */
export function Store({ callServer, hasSignIn }: { callServer: CallServer; hasSignIn: boolean }) {
  const [people, setPeople] = useState<Person[]>();
  const [error, setError] = useState<string>();

  const readPeople = useCallback(async () => {
    setPeople((await callServer<{ people: Person[] }>("GET", "/v1/people")).people);
  }, [callServer]);
  useEffect(() => {
    readPeople().catch((error: Error) => setError(error.message));
  }, [readPeople]);

  const isOwner = people?.some(({ isYou, role }) => isYou && role === "owner") ?? false;
  return (
    <>
      {people && <People {...{ callServer, people, isOwner, hasSignIn }} onChange={readPeople} />}
      {error ? <p role="alert">{error}</p> : !people && <p>Reading the people…</p>}
      <ApiKeys {...{ callServer, isOwner }} />
    </>
  );
}
