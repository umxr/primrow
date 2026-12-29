import { type FormEvent, type ReactNode, useId, useRef } from "react";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import { useDraft } from "./draft.ts";
import { DraftBar } from "./draft-bar.tsx";
import { FileImport } from "./file-import.tsx";
import { type Draft, describeRedirect, describeSynonym, toTexts } from "./rules.ts";
import { type CallServer, PageRefusal } from "./server.ts";
import { useOrder } from "./theme-order.tsx";
import { REDIRECTS, SYNONYMS } from "./words-file.ts";

/** The limits of the server for one entry. */
const SYNONYM = { texts: 11, characters: 100 };
const REDIRECT = { texts: 50, characters: 200 };
/** The same object for each render. */
const NONE: never[] = [];

interface EntriesProps<T> {
  title: string;
  all: T[];
  describe: (one: T) => string;
  canEdit: boolean;
  onChange: (edit: (all: T[]) => T[]) => Promise<boolean>;
  /** What the entries do, and the forms for new ones. */
  help: ReactNode;
  /** Before the list, because a list with hundreds of entries would hide it. */
  fileImport: ReactNode;
  children: ReactNode;
}

function Entries<T>(props: EntriesProps<T>) {
  const { title, all, describe, canEdit, onChange, help, fileImport, children } = props;
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  async function remove(one: T, button: HTMLButtonElement) {
    // A different save can come first and give new objects, so this compares the content. Two
    // entries can be different and have the same text on the page.
    const isRemoved = await onChange((all) => {
      const place = all.findIndex((other) => JSON.stringify(other) === JSON.stringify(one));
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
      {canEdit && fileImport}
      {all.length === 0 && <p>Your store has no {title.toLowerCase()}.</p>}
      <ul aria-labelledby={id} className="rows long">
        {all.map(describe).map((text, place) => (
          // The place is necessary, because the server permits two equal entries.
          <li key={`${place} ${text}`}>
            <span>{text}</span>
            {canEdit && (
              <button
                type="button"
                aria-label={`Remove: ${text}`}
                onKeyDown={ignoreHeldKey}
                onClick={(event) => {
                  // The next entry can already be below the mouse.
                  const one = isDecision(event) && all[place];
                  if (one) remove(one, event.currentTarget);
                }}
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
  const sending = useRef(new Set<string>());
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const textOf = () => JSON.stringify([...new FormData(form)]);
    const sent = textOf();
    const data = new FormData(form);
    // The person can select "Add" again before the server answers.
    if (sending.current.has(sent)) return;
    sending.current.add(sent);
    const isAdded = await onAdd((field) => String(data.get(field)).trim());
    sending.current.delete(sent);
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

interface WordsProps {
  callServer: CallServer;
  canEdit: boolean;
  /** Tells about work that failed after the person opened a different view. */
  onLost: (message: string) => void;
}

/** Here a person tells what the words of the shoppers mean. */
export function Words({ callServer, canEdit, onLost }: WordsProps) {
  const { draft, change, setError, ...bar } = useDraft(callServer, onLost);
  const { time } = useOrder(callServer, undefined, bar.isPublished);
  if (!draft) return bar.error ? <p role="alert">{bar.error}</p> : <p>Reading the synonyms…</p>;

  /** Changes one part of the draft, and keeps all others. */
  const changeOf =
    <K extends "synonyms" | "redirects">(part: K) =>
    (edit: (all: NonNullable<Draft[K]>) => NonNullable<Draft[K]>) =>
      change((draft) => ({ [part]: edit(draft[part] ?? ([] as NonNullable<Draft[K]>)) }));
  /** The person saw what the file does to this version, and not to a different one. */
  const addFromFile =
    <K extends "synonyms" | "redirects">(part: K) =>
    (entries: NonNullable<Draft[K]>, version: number) =>
      change((draft) => {
        if (draft.version !== version) {
          throw new PageRefusal(
            "The draft changed after the page examined your file, so nothing is added. Look at the new numbers, then add the rows again.",
          );
        }
        return { [part]: [...(draft[part] ?? []), ...entries] };
      });
  const ofFile = { callServer, version: draft.version };
  /** The server also refuses these lists, but it does not tell the cause in the words of the page. */
  function areGood(max: typeof SYNONYM, min: number, ...lists: string[][]) {
    const counts = lists.map(({ length }) => length);
    const isLong = lists.flat().some(({ length }) => length > max.characters);
    if (isLong) setError(`A text can have ${max.characters} characters at most.`);
    else if (Math.max(...counts) > max.texts)
      setError(`Write ${max.texts} texts at most in one field.`);
    else if (Math.min(...counts) >= min) return true;
    else if (min === 1) setError("Write a text in each field.");
    else setError("Write two texts or more, with a comma and a space between them.");
    return false;
  }
  const changeSynonyms = changeOf("synonyms");
  const changeRedirects = changeOf("redirects");

  return (
    <>
      <DraftBar {...{ canEdit, time, ...bar }} />
      <Entries
        title="Synonyms"
        all={draft.synonyms ?? []}
        describe={describeSynonym}
        canEdit={canEdit}
        onChange={changeSynonyms}
        help="Shoppers use other words than your titles. With synonyms, a search also finds these products."
        fileImport={
          <FileImport
            {...ofFile}
            format={SYNONYMS}
            all={draft.synonyms ?? NONE}
            describe={describeSynonym}
            onAdd={addFromFile("synonyms")}
          />
        }
      >
        <NewEntry
          name="Add texts that mean the same"
          fields={{ words: { label: "Texts that mean the same", example: "sofa, couch" } }}
          onAdd={async (read) => {
            const words = toTexts(read("words"));
            return areGood(SYNONYM, 2, words) && changeSynonyms((all) => [...all, { words }]);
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
            return areGood(SYNONYM, 1, from, to) && changeSynonyms((all) => [...all, { from, to }]);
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
        fileImport={
          <FileImport
            {...ofFile}
            format={REDIRECTS}
            all={draft.redirects ?? NONE}
            describe={describeRedirect}
            onAdd={addFromFile("redirects")}
          />
        }
      >
        <NewEntry
          name="Add a redirect"
          fields={{
            queries: { label: "Search texts", example: "delivery, shipping costs" },
            url: { label: "Page", example: "/pages/delivery" },
          }}
          onAdd={async (read) => {
            const queries = toTexts(read("queries"));
            const isGood = areGood(REDIRECT, 1, queries);
            return isGood && changeRedirects((all) => [...all, { queries, url: read("url") }]);
          }}
        />
      </Entries>
    </>
  );
}
