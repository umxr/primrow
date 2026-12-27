import { useCallback, useEffect, useRef, useState } from "react";
import type { Draft } from "./rules.ts";
import { type CallServer, isStale } from "./server.ts";
import { allSaved, askBeforeClose, useLost } from "./unsaved.ts";

/** The server also names the place in the request, such as "redirects.1.url: ". */
const withoutPlace = (text: string) => text.replace(/^(rules|synonyms|redirects)[^\s:]*: /, "");

/**
 * Reads the draft, and saves each change of it. The requests go one after the other, because each
 * save names the version that the save before it made.
 */
export function useDraft(callServer: CallServer, onLost: (message: string) => void) {
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState<string>();
  // The work in the queue needs the newest draft, and not that of a render.
  const newest = useRef<Draft>(undefined);
  /** The version that the last save of this page made. */
  const saved = useRef(0);
  const queue = useRef(Promise.resolve(true));
  const failures = useRef(0);
  const unsaved = useRef(0);
  const tellLost = useLost(onLost);

  const show = useCallback((next: Draft) => {
    newest.current = next;
    setDraft(next);
  }, []);
  const load = useCallback(
    async () => show(await callServer<Draft>("GET", "/v1/rules/draft")),
    [callServer, show],
  );
  useEffect(() => {
    allSaved()
      .then(load)
      .catch((error: Error) => setError(error.message));
  }, [load]);

  /**
   * Tells if the work is done. After a change that the server did not save, it does not do the work
   * that the person asked for before the alert, because the person did not know that.
   */
  function enqueue(
    work: (draft: Draft, isDone: () => void) => Promise<void>,
    textOfStale: string,
    isChange: boolean,
  ) {
    const before = failures.current;
    const isDone = askBeforeClose();
    queue.current = queue.current.then(async () => {
      try {
        if (failures.current !== before || !newest.current) return false;
        await work(newest.current, isDone);
        return true;
      } catch (error) {
        // Also when only the answer is lost, because the server can have saved the change.
        await load().catch(() => {});
        if (isChange) failures.current++;
        const text = isStale(error) ? textOfStale : withoutPlace((error as Error).message);
        setError(text);
        tellLost(text);
        return false;
      } finally {
        isDone();
      }
    });
    return queue.current;
  }

  function change(edit: (draft: Draft) => Partial<Draft>) {
    setError(undefined);
    unsaved.current++;
    const isSaved = enqueue(
      async (before) => {
        const { version, published: _, ...rest } = before;
        const data = { ...rest, ...edit(before), basedOn: version };
        const next = await callServer<Draft>("PUT", "/v1/rules/draft", data);
        saved.current = next.version;
        show(next);
      },
      "A different person changed the draft at the same time, so your last changes are not saved. Look at the new draft, then make your changes again.",
      true,
    );
    isSaved.then(() => unsaved.current--);
    return isSaved;
  }

  function publish() {
    // A different person can save before the request, and this person did not see that version.
    const seen = unsaved.current > 0 ? undefined : newest.current?.version;
    setError(undefined);
    enqueue(
      async (_, isDone) => {
        await callServer("POST", "/v1/rules/publish", { version: seen ?? saved.current });
        isDone();
        await load();
      },
      "A different person changed the draft, so nothing is published. Look at the page, then publish again.",
      false,
    );
  }

  return {
    draft,
    error,
    setError,
    change,
    publish,
    isPublished: draft?.published ?? false,
    /** Before the first save, there is nothing to publish. */
    canPublish: draft !== undefined && !draft.published && draft.version > 0,
  };
}
