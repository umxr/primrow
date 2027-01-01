import {
  type MouseEvent,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type Author, nameOfAuthor } from "./authors.ts";
import { describeChanges, type RuleSet } from "./changes.ts";
import { DELETED_COLLECTION, readTitles } from "./collections.tsx";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import { labelOf, type StoreFacts } from "./list.ts";
import type { Person } from "./people.tsx";
import type { Draft } from "./rules.ts";
import { type CallServer, isStale } from "./server.ts";
import { type KeptOrders, readKeptOrders, StoppedBy, useTimeOfChange } from "./theme-order.tsx";
import { timeOf } from "./times.ts";
import { allSaved, askBeforeClose, useLost } from "./unsaved.ts";

interface Version {
  version: number;
  publishedAt: string;
  publishedBy?: Author;
  changedBy: Author[];
  restoredFrom?: number;
}

/** The server keeps so many versions. */
const MAX_VERSIONS = 100;
const VERSIONS = "/v1/rules/versions";
const EMPTY: RuleSet = { rules: [] };

async function readChanges(callServer: CallServer, version: number, before: number | undefined) {
  const read = (version: number) => callServer<RuleSet>("GET", `${VERSIONS}/${version}`);
  const [after, old] = await Promise.all([read(version), before ? read(before) : EMPTY]);
  // The first call finds the collections and the markets that the text needs.
  const [collections, named] = [new Set<string>(), new Set<string>()];
  const addTo = (needed: Set<string>) => (id: string) => {
    needed.add(id);
    return id;
  };
  describeChanges(old, after, addTo(collections), addTo(named));
  const [titles, { markets }] = await Promise.all([
    readTitles(callServer, [...collections]),
    named.size > 0 ? callServer<Pick<StoreFacts, "markets">>("GET", "/v1/store") : { markets: [] },
  ]);
  const labels = new Map(markets.map((market) => [market.id, labelOf(market)]));
  return describeChanges(
    old,
    after,
    (id) => titles.get(id) ?? DELETED_COLLECTION,
    (id) => labels.get(id) ?? "a deleted market",
  );
}

interface ChangesProps {
  callServer: CallServer;
  version: number;
  /** The version before it. Absent for the first version of the store. */
  before: number | undefined;
}
/** Reads the two versions only when the person opens this part. */
function Changes({ callServer, version, before }: ChangesProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [texts, setTexts] = useState<string[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    // A version never changes.
    if (!isOpen || texts) return;
    setError(undefined);
    readChanges(callServer, version, before).then(setTexts, (error: Error) =>
      setError(error.message),
    );
  }, [callServer, version, before, isOpen, texts]);
  return (
    <details onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}>
      <summary>Changes</summary>
      {error && <p role="alert">{error}</p>}
      {!texts && !error && <p>Reading the changes…</p>}
      {texts && (
        <ul aria-label={`Changes of version ${version}`}>
          {(texts.length > 0 ? texts : ["The same rules as the version before it."]).map(
            (text, place) => (
              <li key={`${place} ${text}`}>{text}</li>
            ),
          )}
        </ul>
      )}
    </details>
  );
}

interface HistoryProps {
  callServer: CallServer;
  canEdit: boolean;
  people: Person[] | undefined;
  /** Tells about work that failed after the person opened a different view. */
  onLost: (message: string) => void;
}

/** Here a person sees who changed the draft, and brings an old version back. */
export function History({ callServer, canEdit, people, onLost }: HistoryProps) {
  const [versions, setVersions] = useState<Version[]>();
  const [keys, setKeys] = useState<{ id: string; name: string }[]>();
  const [error, setError] = useState<string>();
  /** The version that comes back with the next click, and what goes away then. */
  const [selected, setSelected] = useState<{
    version: number;
    draft: Draft;
    replaces?: number;
    orders: KeptOrders;
  }>();
  const [isRestoring, setIsRestoring] = useState(false);
  const isBusy = useRef(false);
  const tellLost = useLost(onLost);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  const load = useCallback(async () => {
    const [history, named] = await Promise.all([
      callServer<{ versions: Version[] }>("GET", VERSIONS),
      // Only for the names, so the history also comes without them.
      callServer<{ keys: { id: string; name: string }[] }>("GET", "/v1/keys").catch(
        () => undefined,
      ),
    ]);
    setVersions(history.versions);
    // The keys of an older read can miss a new one, and its name is then wrong.
    setKeys(named?.keys);
    return history.versions;
  }, [callServer]);
  useEffect(() => {
    allSaved()
      .then(load)
      .catch((error: Error) => setError(error.message));
  }, [load]);

  const time = useTimeOfChange(selected?.orders);
  const isStopped = useContext(StoppedBy) !== undefined;
  const nameOf = (author: Author) => nameOfAuthor(author, people, keys);

  /** The button with the focus goes away with its version. */
  function isGone(version: number, all: Version[] | undefined) {
    if (!all || all.some((one) => one.version === version)) return false;
    heading.current?.focus();
    return true;
  }

  async function restore(version: number, event: MouseEvent) {
    if (isBusy.current || !isDecision(event)) return;
    isBusy.current = true;
    setError(undefined);
    try {
      if (selected?.version !== version) {
        // A different person can publish after this page opened, and the person must see it.
        const [draft, all, orders] = await Promise.all([
          callServer<Draft>("GET", "/v1/rules/draft"),
          load(),
          readKeptOrders(callServer),
        ]);
        if (isGone(version, all)) {
          setSelected(undefined);
          return setError(`Version ${version} is gone. Primrow keeps ${MAX_VERSIONS} versions.`);
        }
        const replaces = all[0] && { replaces: all[0].version };
        return setSelected({ version, draft, orders, ...replaces });
      }
      const { draft, replaces } = selected;
      const data = { basedOn: draft.version, replaces };
      const isDone = askBeforeClose();
      setIsRestoring(true);
      await callServer("POST", `${VERSIONS}/${version}/restore`, data).finally(isDone);
      setSelected(undefined);
      // The version is back, also when the page cannot read the new list.
      await load().catch((error: Error) => setError(error.message));
      // The button with the focus goes away.
      heading.current?.focus();
    } catch (error) {
      setSelected(undefined);
      const text = isStale(error)
        ? "A different person changed or published the rules at the same time, so nothing came back. Try again."
        : (error as Error).message;
      setError(text);
      tellLost(text);
      isGone(version, await load().catch(() => undefined));
    } finally {
      isBusy.current = false;
      setIsRestoring(false);
    }
  }
  function keep(event: MouseEvent<HTMLButtonElement>) {
    // After a double click on the button before it, this button is below the mouse.
    if (isBusy.current || !isDecision(event)) return;
    const { previousElementSibling: before } = event.currentTarget;
    if (before instanceof HTMLElement) before.focus();
    setSelected(undefined);
  }

  return (
    <section aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        History
      </h2>
      <p className="detail">
        Each publication of the rules, the synonyms, the redirects and the filters. Each saved
        change uses a number, but only a publication is in this list.
      </p>
      {error && <p role="alert">{error}</p>}
      {!versions && !error && <p>Reading the history…</p>}
      {versions?.length === 0 && <p>Nobody published rules yet.</p>}
      <ol aria-labelledby={id} className="history">
        {versions?.map(({ version, publishedAt, publishedBy, changedBy, restoredFrom }, place) => {
          const before = versions[place + 1]?.version;
          const isSelected = selected?.version === version;
          return (
            <li key={version}>
              <div className="bar">
                <h3>Version {version}</h3>
                <time dateTime={publishedAt}>{timeOf(publishedAt)}</time>
                {place === 0 && !isStopped && (
                  <span className="tag">Shoppers have this version</span>
                )}
                {canEdit && place > 0 && (
                  <div className="buttons">
                    <button
                      type="button"
                      aria-disabled={isRestoring}
                      onKeyDown={ignoreHeldKey}
                      onClick={(event) => restore(version, event)}
                    >
                      {isSelected ? "Confirm: bring" : "Bring"} version {version} back
                    </button>
                    {isSelected && (
                      <button type="button" aria-disabled={isRestoring} onClick={keep}>
                        Keep the rules
                      </button>
                    )}
                  </div>
                )}
              </div>
              {isSelected && (
                <p role="status" className="note">
                  {isRestoring
                    ? `Bringing version ${version} back…`
                    : `Shoppers then get version ${version} ${time}`}
                  {!isRestoring &&
                    !selected.draft.published &&
                    " The changes that nobody published go away."}
                </p>
              )}
              <p className="detail">
                {[
                  publishedBy && `Published by ${nameOf(publishedBy)}`,
                  changedBy.length > 0 && `Changed by ${changedBy.map(nameOf).join(", ")}`,
                  restoredFrom !== undefined && `Brought version ${restoredFrom} back`,
                ]
                  .filter(Boolean)
                  .join(". ")}
              </p>
              {before === undefined && versions.length >= MAX_VERSIONS ? (
                <p className="detail">
                  Primrow keeps {MAX_VERSIONS} versions, so it cannot tell the changes of this one.
                </p>
              ) : (
                <Changes {...{ callServer, version, before }} />
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
