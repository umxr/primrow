import { useCallback, useEffect, useRef, useState } from "react";
import type { Draft } from "./rules.ts";
import { type CallServer, isStale } from "./server.ts";

/** The server also names the place in the request, such as "redirects.1.url: ". */
const withoutPlace = (text: string) => text.replace(/^(rules|synonyms|redirects)[^\s:]*: /, "");

/**
 * Reads the draft, and saves each change of it. The requests go one after the other, because each
 * save names the version that the save before it made.
 */
export function useDraft(callServer: CallServer) {
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState<string>();
  // The work in the queue needs the newest draft, and not that of a render.
  const newest = useRef<Draft>(undefined);
  const queue = useRef(Promise.resolve(true));
  const failures = useRef(0);

  const show = useCallback((next: Draft) => {
    newest.current = next;
    setDraft(next);
  }, []);
  const load = useCallback(
    async () => show(await callServer<Draft>("GET", "/v1/rules/draft")),
    [callServer, show],
  );
  useEffect(() => {
    load().catch((error: Error) => setError(error.message));
  }, [load]);

  /** Tells if the work is done. */
  function enqueue(work: (draft: Draft) => Promise<void>, textOfStale: string) {
    queue.current = queue.current.then(async () => {
      try {
        if (newest.current) await work(newest.current);
        return true;
      } catch (error) {
        failures.current++;
        // Also when only the answer is lost, because the server can have saved the change.
        await load().catch(() => {});
        setError(isStale(error) ? textOfStale : withoutPlace((error as Error).message));
        return false;
      }
    });
    return queue.current;
  }

  function change(edit: (draft: Draft) => Partial<Draft>) {
    setError(undefined);
    return enqueue(async (before) => {
      const { version, published: _, ...rest } = before;
      const data = { ...rest, ...edit(before), basedOn: version };
      show(await callServer<Draft>("PUT", "/v1/rules/draft", data));
    }, "A different person changed the draft at the same time, so your last change is not saved. The page now shows the draft of this person.");
  }

  function publish() {
    const before = failures.current;
    setError(undefined);
    enqueue(async ({ version }) => {
      // The person wanted to publish a change that the server did not save.
      if (failures.current !== before) return;
      await callServer("POST", "/v1/rules/publish", { version });
      await load();
    }, "A different person changed the draft, so nothing is published. Look at the page, then publish again.");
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
