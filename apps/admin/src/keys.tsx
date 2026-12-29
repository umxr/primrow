import { type FormEvent, type MouseEvent, useEffect, useRef, useState } from "react";
import { type Author, nameOfAuthor } from "./authors.ts";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import { focusOn } from "./focus.ts";
import type { Person } from "./people.tsx";
import type { CallServer } from "./server.ts";
import type { ChangeList } from "./server-list.ts";

export interface ApiKey {
  id: string;
  type: "public" | "secret";
  name: string;
  /** Absent for a secret key, except in the answer that makes it. */
  key?: string;
  /** Absent when the server does not know it. */
  madeBy?: Author;
  /** The people who led to the invitation of this person. */
  invitedBy?: string[];
}

interface ApiKeysProps {
  callServer: CallServer;
  isOwner: boolean;
  people: Person[] | undefined;
  keys: ApiKey[];
  /** Reads the keys again. */
  readKeys: () => Promise<void>;
  changeKeys: ChangeList<ApiKey>;
}

export function ApiKeys(props: ApiKeysProps) {
  const { callServer, isOwner, people, keys, readKeys, changeKeys } = props;
  const [error, setError] = useState<string>();
  const [newSecret, setNewSecret] = useState<ApiKey>();
  /** The key that the merchant wants to delete. The second click deletes it. */
  const [selectedId, setSelectedId] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    readKeys().catch((error: Error) => setError(error.message));
  }, [readKeys]);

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
      const created = await callServer<ApiKey>("POST", "/v1/keys", data);
      form.reset();
      const { key: _, ...withoutKey } = created;
      const isSecret = created.type === "secret";
      changeKeys((keys) => [
        // A list that the page read at the same time can have the new key already.
        ...keys.filter(({ id }) => id !== created.id),
        isSecret ? withoutKey : created,
      ]);
      if (isSecret) setNewSecret(created);
    });
  }

  function remove({ id, name }: ApiKey, event: MouseEvent) {
    if (selectedId !== id) return setSelectedId(id);
    if (!isDecision(event)) return;
    run(async () => {
      await callServer("DELETE", `/v1/keys/${id}`).catch(async (error) => {
        // A different owner can be faster. Only the list can tell this, because a proxy also sends 404.
        await readKeys().catch(() => {});
        throw error;
      });
      changeKeys((keys) => keys.filter((key) => key.id !== id));
      // The button with the focus goes away.
      heading.current?.focus();
      // A different owner can have made keys, and the merchant must see them.
      await readKeys().catch(() => {
        throw new Error(
          `The key “${name}” is deleted. But the list below can be old, so load this page again.`,
        );
      });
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
            {key.madeBy && (
              <span className="detail">made by {nameOfAuthor(key.madeBy, people, keys)}</span>
            )}{" "}
            {isOwner && (
              <button
                type="button"
                onKeyDown={ignoreHeldKey}
                onClick={(event) => remove(key, event)}
              >
                {selectedId === key.id ? "Confirm: delete" : "Delete"} “{key.name}”
              </button>
            )}
            {isOwner && selectedId === key.id && (
              <>
                {" "}
                <button
                  type="button"
                  onClick={(event) => {
                    setSelectedId(undefined);
                    // This button goes away.
                    focusOn(event.currentTarget.previousElementSibling as HTMLElement);
                  }}
                >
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
            A person who has it can change the search of your store.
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
      ) : isOwner ? (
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
      ) : null}
    </section>
  );
}
