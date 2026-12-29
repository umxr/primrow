import { useCallback, useRef, useState } from "react";
import type { CallServer } from "./server.ts";

/** Shows a change that the server made already. */
export type ChangeList<Item> = (change: (items: Item[]) => Item[]) => void;

/** A list of the server that this page also changes, such as the API keys. */
export function useList<Item>(callServer: CallServer, name: "keys" | "webhooks") {
  const [items, setItems] = useState<Item[]>([]);
  /** Counts the changes that this page made. */
  const changes = useRef(0);
  /** The number of the last request, and of the request that gave the present list. */
  const reads = useRef({ last: 0, used: 0 });

  const read = useCallback(async () => {
    for (;;) {
      const before = changes.current;
      const number = ++reads.current.last;
      const answer = await callServer<Record<string, Item[]>>("GET", `/v1/${name}`);
      // The page has a newer list.
      if (number < reads.current.used) return;
      // Else a list from before a change takes this change back on the page.
      if (changes.current === before) {
        reads.current.used = number;
        return setItems(answer[name] ?? []);
      }
    }
  }, [callServer, name]);
  const change: ChangeList<Item> = useCallback((change) => {
    changes.current++;
    setItems(change);
  }, []);
  return [items, read, change] as const;
}
