import { type MouseEvent, useRef, useState } from "react";
import { useAnswer } from "./answer.ts";
import { isDecision } from "./decision.ts";
import type { CallServer } from "./server.ts";

export interface NamedCollection {
  id: string;
  title: string;
}
interface Found {
  collections: (NamedCollection & { products: number })[];
  total: number;
}

/** The server gives so many collections in one answer. */
const MAX_TITLES = 100;
/** The title of a collection that `readTitles` did not find. */
export const DELETED_COLLECTION = "a deleted collection";

/** Gives no title for a collection that is not in the store. */
export async function readTitles(callServer: CallServer, ids: string[]) {
  const titles = new Map<string, string>();
  const needed = [...new Set(ids)];
  for (let start = 0; start < needed.length; start += MAX_TITLES) {
    const wanted = needed.slice(start, start + MAX_TITLES).map((id) => ["id", id]);
    const query = new URLSearchParams([...wanted, ["limit", `${MAX_TITLES}`]]);
    const { collections } = await callServer<Found>("GET", `/v1/collections?${query}`);
    for (const { id, title } of collections) titles.set(id, title);
  }
  return titles;
}

interface FindCollectionProps {
  callServer: CallServer;
  label: string;
  /** The name of the list for a screen reader. */
  listLabel: string;
  /**
   * The ID of the collection that the page shows now. Without this property, each click adds a
   * collection to something, and the person can then search for the next one.
   */
  selected?: string | undefined;
  onSelect: (collection: NamedCollection) => void;
  /** After a change of this number, the list reads the collections again. */
  version?: number | undefined;
}

/** A person finds a collection by its title, and never sees its ID. */
export function FindCollection(props: FindCollectionProps) {
  const { callServer, label, listLabel, selected, onSelect, version } = props;
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const isChoice = "selected" in props;
  const query = new URLSearchParams({ q: text.trim(), limit: "10" });
  const { data, error } = useAnswer<Found>(callServer, `/v1/collections?${query}`, version);
  function select(event: MouseEvent, collection: NamedCollection) {
    // The next list can be below the mouse at the second click of a double click.
    if (!isDecision(event)) return;
    onSelect(collection);
    if (isChoice) return;
    setText("");
    input.current?.focus();
  }
  return (
    <div>
      <label>
        {label}{" "}
        <input
          ref={input}
          type="search"
          autoComplete="off"
          maxLength={200}
          value={text}
          onChange={({ target }) => setText(target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <ul className="results" aria-label={listLabel}>
        {data?.collections.map(({ id, title, products }) => (
          <li key={id}>
            <button
              type="button"
              aria-pressed={isChoice ? id === selected : undefined}
              onClick={(event) => select(event, { id, title })}
            >
              {title} <span className="detail">{products.toLocaleString("en")}</span>
            </button>
          </li>
        ))}
      </ul>
      {data && data.collections.length > 0 && (
        <p className="detail">
          These numbers also have products that shoppers cannot see, such as drafts and hidden
          products.
        </p>
      )}
      {data && (
        <p className="detail" aria-live="polite">
          {data.total > data.collections.length
            ? `${data.collections.length} of ${data.total.toLocaleString("en")} collections. Write a part of the title.`
            : data.total === 0 && "No collection has this title."}
        </p>
      )}
    </div>
  );
}
