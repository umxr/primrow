import { type FormEvent, type ReactNode, useId, useRef } from "react";
import { useDraft } from "./draft.ts";
import { DraftBar } from "./draft-bar.tsx";
import type { Draft, Redirect, Synonym } from "./rules.ts";
import type { CallServer } from "./server.ts";

/** The limit of the server for one entry. */
const MAX_TEXTS = 11;

/** A comma has no function in a search, so it can be between two texts. */
const toTexts = (value: string) => [
  ...new Set(
    value
      .split(",")
      .map((text) => text.trim())
      .filter(Boolean),
  ),
];
const toText = (texts: string[]) => texts.join(", ");

const describeSynonym = (one: Synonym) =>
  "words" in one ? one.words.join(" = ") : `${toText(one.from)} → ${toText(one.to)}`;
const describeRedirect = ({ queries, url }: Redirect) => `${toText(queries)} → ${url}`;

interface EntriesProps<T> {
  title: string;
  all: T[];
  describe: (one: T) => string;
  canEdit: boolean;
  onChange: (edit: (all: T[]) => T[]) => Promise<boolean>;
  /** What the entries do, and the forms for new ones. */
  help: ReactNode;
  children: ReactNode;
}

function Entries<T>({ title, all, describe, canEdit, onChange, help, children }: EntriesProps<T>) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  async function remove(one: T, button: HTMLButtonElement) {
    // A different save can come first and give new objects, so this compares the content.
    const isRemoved = await onChange((all) => {
      const place = all.findIndex((other) => describe(other) === describe(one));
      return place < 0 ? all : all.toSpliced(place, 1);
    });
    // The button goes away. Without this, the next Tab key starts at the top of the page.
    const { activeElement } = document;
    if (isRemoved && (activeElement === button || activeElement === document.body)) {
      heading.current?.focus({ preventScroll: true });
    }
  }

  return (
    <section aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        {title}
      </h2>
      <p className="detail">{help}</p>
      {all.length === 0 && <p>Your store has no {title.toLowerCase()}.</p>}
      <ul aria-labelledby={id} className="rows">
        {all.map(describe).map((text, place) => (
          // The place is necessary, because the server permits two equal entries.
          <li key={`${place} ${text}`}>
            <span>{text}</span>
            {canEdit && (
              <button
                type="button"
                aria-label={`Remove: ${text}`}
                onClick={({ currentTarget }) => all[place] && remove(all[place], currentTarget)}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {canEdit && children}
    </section>
  );
}

interface NewEntryProps {
  name: string;
  /** The name and the label of each field. */
  fields: Record<string, { label: string; example: string }>;
  onAdd: (read: (field: string) => string) => Promise<boolean>;
}

/** Keeps the texts of the person until the server has them. */
function NewEntry({ name, fields, onAdd }: NewEntryProps) {
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const textOf = () => JSON.stringify([...new FormData(form)]);
    const sent = textOf();
    const data = new FormData(form);
    const isAdded = await onAdd((field) => String(data.get(field)).trim());
    // The person can already write the next entry.
    if (!isAdded || textOf() !== sent) return;
    form.reset();
    if (form.contains(document.activeElement)) form.querySelector("input")?.focus();
  }
  return (
    <form aria-label={name} onSubmit={add}>
      {Object.entries(fields).map(([field, { label, example }]) => (
        <label key={field}>
          {label} <input name={field} required autoComplete="off" placeholder={example} />
        </label>
      ))}
      <button type="submit">Add</button>
    </form>
  );
}

/** Here a person tells what the words of the shoppers mean. */
export function Words({ callServer, canEdit }: { callServer: CallServer; canEdit: boolean }) {
  const { draft, change, setError, ...bar } = useDraft(callServer);
  if (!draft) return bar.error ? <p role="alert">{bar.error}</p> : <p>Reading the synonyms…</p>;

  /** Changes one part of the draft, and keeps all others. */
  const changeOf =
    <K extends "synonyms" | "redirects">(part: K) =>
    (edit: (all: NonNullable<Draft[K]>) => NonNullable<Draft[K]>) =>
      change((draft) => ({ [part]: edit(draft[part] ?? ([] as NonNullable<Draft[K]>)) }));
  /** The server also refuses these lists, but it does not tell the cause in the words of the page. */
  function areGood(min: number, ...lists: string[][]) {
    const counts = lists.map(({ length }) => length);
    if (Math.max(...counts) > MAX_TEXTS) setError(`Write ${MAX_TEXTS} texts at most in one field.`);
    else if (Math.min(...counts) >= min) return true;
    else if (min === 1) setError("Write a text in each field.");
    else setError("Write two texts or more, with a comma between them.");
    return false;
  }
  const changeSynonyms = changeOf("synonyms");
  const changeRedirects = changeOf("redirects");

  return (
    <>
      <DraftBar {...{ canEdit, ...bar }} />
      <Entries
        title="Synonyms"
        all={draft.synonyms ?? []}
        describe={describeSynonym}
        canEdit={canEdit}
        onChange={changeSynonyms}
        help="Shoppers use other words than your titles. With synonyms, a search also finds these products."
      >
        <NewEntry
          name="Add texts that mean the same"
          fields={{ words: { label: "Texts that mean the same", example: "sofa, couch" } }}
          onAdd={async (read) => {
            const words = toTexts(read("words"));
            return areGood(2, words) && changeSynonyms((all) => [...all, { words }]);
          }}
        />
        <NewEntry
          name="Add synonyms in one direction"
          fields={{
            from: { label: "A search for", example: "laptop" },
            to: { label: "Also finds", example: "notebook" },
          }}
          onAdd={async (read) => {
            const [from, to] = [toTexts(read("from")), toTexts(read("to"))];
            return areGood(1, from, to) && changeSynonyms((all) => [...all, { from, to }]);
          }}
        />
      </Entries>
      <Entries
        title="Redirects"
        all={draft.redirects ?? []}
        describe={describeRedirect}
        canEdit={canEdit}
        onChange={changeRedirects}
        help="For some search texts, a page is better than a list of products."
      >
        <NewEntry
          name="Add a redirect"
          fields={{
            queries: { label: "Search texts", example: "delivery, shipping costs" },
            url: { label: "Page", example: "/pages/delivery" },
          }}
          onAdd={async (read) => {
            const queries = toTexts(read("queries"));
            const isGood = areGood(1, queries);
            return isGood && changeRedirects((all) => [...all, { queries, url: read("url") }]);
          }}
        />
      </Entries>
    </>
  );
}
