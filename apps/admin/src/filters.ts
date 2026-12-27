import { useCallback, useEffect, useRef, useState } from "react";
import { type CallServer, isStale, withoutPlace } from "./server.ts";
import { askBeforeClose } from "./unsaved.ts";

/** Values that a shopper sees as one value. */
export interface Group {
  value: string;
  /** The names in other languages. */
  labels?: Record<string, string>;
  values: string[];
}
export interface StoreFilter {
  name: string;
  groups?: Group[];
}
interface SavedFilters {
  version: number;
  filters: StoreFilter[];
}

const LABELS: Record<string, string> = {
  vendor: "Vendor",
  type: "Type",
  tag: "Tag",
  available: "Availability",
  price: "Price",
};
/** Tells the name of a filter in the words of a merchant. "option.Color" is only "Color". */
export function labelOf(name: string) {
  const label = LABELS[name] ?? name.slice(name.indexOf(".") + 1);
  return name.startsWith("number.") ? `${label} (range)` : label;
}
export const kindOf = (name: string) => {
  if (name.startsWith("option.")) return "Options";
  return Object.hasOwn(LABELS, name) ? "All products" : "Metafields";
};
/** The other filters have only numbers, or only two values. */
export const canGroup = (name: string) => !/^(available|price|number\..*)$/s.test(name);

export const changeGroups = (
  filters: StoreFilter[],
  name: string,
  edit: (groups: Group[]) => Group[],
) =>
  filters.map((filter) => {
    if (filter.name !== name) return filter;
    const groups = edit(filter.groups ?? []);
    return groups.length > 0 ? { name, groups } : { name };
  });

/** The server also refuses these groups, but it names only their place in the request. */
function findProblem(filters: StoreFilter[]) {
  for (const { name, groups = [] } of filters) {
    const label = labelOf(name);
    for (const { value, values } of groups) {
      if (value.trim() === "") return `A group of “${label}” has no name.`;
      if (values.length === 0) return `The group “${value}” of “${label}” has no value.`;
    }
  }
}

/**
 * The filters have no draft on the server. The page keeps the changes until the person saves them,
 * so shoppers do not see one half of a group.
 */
export function useFilters(callServer: CallServer) {
  const [saved, setSaved] = useState<SavedFilters>();
  /** With the version that the person changed. */
  const [changed, setChanged] = useState<SavedFilters>();
  // Two changes can come before the next render, and a save needs the newest state.
  const newest = useRef<{ saved?: SavedFilters | undefined; changed?: SavedFilters | undefined }>(
    {},
  );
  const [error, setError] = useState<string>();
  const isSaving = useRef(false);

  const show = useCallback((next: typeof newest.current) => {
    newest.current = { ...newest.current, ...next };
    setSaved(newest.current.saved);
    setChanged(newest.current.changed);
  }, []);
  const load = useCallback(async () => {
    try {
      const next = await callServer<SavedFilters>("GET", "/v1/filters");
      // The answer of a save can come before that of an earlier request.
      if (next.version >= (newest.current.saved?.version ?? 0)) show({ saved: next });
      return true;
    } catch (error) {
      setError((error as Error).message);
      return false;
    }
  }, [callServer, show]);

  const hasChanges = changed !== undefined;
  useEffect(() => (hasChanges ? askBeforeClose(false) : undefined), [hasChanges]);

  function change(edit: (filters: StoreFilter[]) => StoreFilter[]) {
    setError(undefined);
    const from = newest.current.changed ?? newest.current.saved;
    if (from) show({ changed: { ...from, filters: edit(from.filters) } });
  }

  async function save() {
    const { changed } = newest.current;
    if (!changed || isSaving.current) return;
    const problem = findProblem(changed.filters);
    setError(problem);
    if (problem) return;
    isSaving.current = true;
    try {
      const { filters, version: basedOn } = changed;
      const next = await callServer<SavedFilters>("PUT", "/v1/filters", { filters, basedOn });
      // The person can make the next change during the save.
      const now = newest.current.changed;
      const later = now && now !== changed ? { ...now, version: next.version } : undefined;
      show({ saved: next, changed: later });
    } catch (error) {
      setError(
        isStale(error)
          ? "The filters changed after you opened them, for example by a different person. Your changes are still on the page “Filters”, but they are not saved. “Discard” shows the newest filters."
          : withoutPlace((error as Error).message),
      );
    } finally {
      isSaving.current = false;
    }
  }

  async function discard() {
    setError(undefined);
    if (await load()) show({ changed: undefined });
  }

  return {
    filters: (changed ?? saved)?.filters,
    hasChanges,
    /** The merchant saved the filters one time or more. */
    isSaved: (saved?.version ?? 0) > 0,
    error,
    setError,
    load,
    change,
    save,
    discard,
  };
}
