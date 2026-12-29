import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Draft } from "./rules.ts";
import { type CallServer, isStale, ServerError, textOfFailedSave, withoutPlace } from "./server.ts";
import { allSaved, askBeforeClose, useLost } from "./unsaved.ts";

/** The server refuses a large request before it reads it, so it cannot tell the cause. */
const textOf = (error: unknown) =>
  error instanceof ServerError && error.status === 413
    ? "Your change is not saved, because the draft is then too large. All rules, synonyms and redirects together can have 1 MB."
    : textOfFailedSave(error);

/**
 * Reads the draft, and saves each change of it. The requests go one after the other, because each
 * save names the version that the save before it made.
 */
export function useDraft(callServer: CallServer, onLost: (message: string) => void) {
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState<string>();
  // The work in the queue needs the newest draft, and not that of a render.
  const newest = useRef<Draft>(undefined);
  const queue = useRef(Promise.resolve(true));
  const failures = useRef(0);
  /** The versions of other people that the page read. */
  const surprises = useRef(0);
  const tellLost = useLost(onLost);

  const show = useCallback((next: Draft) => {
    newest.current = next;
    // Without a wait, because “Publish” sends this draft from now on.
    flushSync(() => setDraft(next));
  }, []);
  const load = useCallback(async () => {
    const next = await callServer<Draft>("GET", "/v1/rules/draft");
    if (newest.current && next.version !== newest.current.version) surprises.current++;
    show(next);
  }, [callServer, show]);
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
        const text = isStale(error)
          ? textOfStale
          : isChange
            ? textOf(error)
            : withoutPlace((error as Error).message);
        // Before the next click, because the page shows the new draft already.
        flushSync(() => setError(text));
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
    return enqueue(
      async (before) => {
        const { version, published: _, ...rest } = before;
        const data = { ...rest, ...edit(before), basedOn: version };
        show(await callServer<Draft>("PUT", "/v1/rules/draft", data));
      },
      "A different person changed the draft at the same time, so your last changes are not saved. Look at the new draft, then make your changes again.",
      true,
    );
  }

  function publish() {
    const textOfStale =
      "A different person changed the draft, so nothing is published. Look at the page, then publish again.";
    const before = surprises.current;
    setError(undefined);
    enqueue(
      async ({ version }, isDone) => {
        // The person did not see this version when they selected the button. The server cannot know it.
        if (surprises.current !== before) throw new Error(textOfStale);
        await callServer("POST", "/v1/rules/publish", { version });
        isDone();
        await load();
      },
      textOfStale,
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
