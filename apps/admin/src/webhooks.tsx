import { type MouseEvent, useEffect, useRef, useState } from "react";
import { type Author, nameOfAuthor } from "./authors.ts";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import { focusOn } from "./focus.ts";
import type { ApiKey } from "./keys.tsx";
import type { Person } from "./people.tsx";
import type { CallServer } from "./server.ts";
import type { ChangeList } from "./server-list.ts";

export interface Webhook {
  id: string;
  url: string;
  /** Absent when the server does not know it. */
  madeBy?: Author;
  /** The person who made it or its key is last. The one before invited this person, and so on. */
  ledBy?: string[];
}

/** Without the part that can contain a secret, for a text that stays on the page. */
export function addressOf({ url }: Webhook) {
  const { origin, pathname } = new URL(url);
  return origin + pathname;
}

interface WebhooksProps {
  callServer: CallServer;
  people: Person[] | undefined;
  keys: ApiKey[];
  webhooks: Webhook[];
  readWebhooks: () => Promise<void>;
  changeWebhooks: ChangeList<Webhook>;
}

/** Only for an owner. A program makes a webhook, so most stores have none and see nothing here. */
export function Webhooks(props: WebhooksProps) {
  const { callServer, people, keys, webhooks, readWebhooks, changeWebhooks } = props;
  const [error, setError] = useState<string>();
  const [hasDeleted, setHasDeleted] = useState(false);
  /** The second click deletes it. */
  const [selectedId, setSelectedId] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    readWebhooks().catch((error: Error) => setError(error.message));
  }, [readWebhooks]);

  async function remove({ id }: Webhook, event: MouseEvent) {
    if (selectedId !== id) return setSelectedId(id);
    if (!isDecision(event) || isBusy) return;
    setIsBusy(true);
    setError(undefined);
    try {
      await callServer("DELETE", `/v1/webhooks/${id}`);
      setHasDeleted(true);
      changeWebhooks((all) => all.filter((webhook) => webhook.id !== id));
    } catch (error) {
      setError((error as Error).message);
      // A different owner can be faster.
      await readWebhooks().catch(() => {});
    }
    setIsBusy(false);
    // The button with the focus goes away.
    heading.current?.focus();
  }

  // The part stays after the last deletion, because the focus is in it.
  if (webhooks.length === 0 && !error && !hasDeleted) return null;
  return (
    <section aria-labelledby="webhooks">
      <h2 id="webhooks" ref={heading} tabIndex={-1}>
        Webhooks
      </h2>
      <p className="detail">
        {webhooks.length > 0
          ? "Primrow sends a message to these addresses each time a person or a program publishes the rules."
          : "There are no webhooks now."}
      </p>
      {error && <p role="alert">{error}</p>}
      <ul>
        {webhooks.map((webhook) => (
          <li key={webhook.id}>
            <code>{webhook.url}</code>{" "}
            {webhook.madeBy && (
              <span className="detail">made by {nameOfAuthor(webhook.madeBy, people, keys)}</span>
            )}{" "}
            <button
              type="button"
              aria-label={`${selectedId === webhook.id ? "Confirm: delete" : "Delete"} the webhook ${addressOf(webhook)}`}
              onKeyDown={ignoreHeldKey}
              onClick={(event) => remove(webhook, event)}
            >
              {selectedId === webhook.id ? "Confirm: delete" : "Delete"}
            </button>
            {selectedId === webhook.id && (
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
                <span role="status"> This address then gets no more messages.</span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
