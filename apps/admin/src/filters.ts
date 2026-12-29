import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type CallServer, isStale, isTooLarge, withoutPlace } from "./server.ts";
import { askBeforeClose } from "./unsaved.ts";

/** Values that a shopper sees as one value. */
export interface Group {
  value: string;
  /** The names in other languages. */
  labels?: Record<string, string>;
  values: string[];
  /** Only the page knows it. The name can change, and the place too. */
  key: string;
}
export interface StoreFilter {
  name: string;
  groups?: Group[];
}
interface SavedFilters {
  version: number;
  filters: StoreFilter[];
}

let keys = 0;
export const newGroup = (): Group => ({ value: "", values: [], key: `${++keys}` });

/** What the server knows of the filters. */
const withoutKeys = (filters: StoreFilter[]) =>
  filters.map(({ name, groups }) => ({
    name,
    ...(groups && {
      groups: groups.map(({ value, labels, values }) => ({ value, labels, values })),
    }),
  }));
const isSame = (one: StoreFilter[], other: StoreFilter[]) =>
  JSON.stringify(withoutKeys(one)) === JSON.stringify(withoutKeys(other));

/** The filters of the server have no keys. A known group keeps its key, and thus also its fields. */
const withKeys = ({ version, filters }: SavedFilters, known: StoreFilter[] = []) => ({
  version,
  filters: filters.map(({ name, groups }) => {
    const old = known.find((filter) => filter.name === name)?.groups;
    const keyOf = ({ value }: Group) => old?.find((group) => group.value === value)?.key;
    return {
      name,
      ...(groups && {
        groups: groups.map((one) => ({ ...one, key: keyOf(one) ?? newGroup().key })),
      }),
    };
  }),
});
const withoutSpaces = (filters: StoreFilter[]): StoreFilter[] =>
  filters.map(({ groups, ...filter }) => ({
    ...filter,
    ...(groups && { groups: groups.map((one) => ({ ...one, value: one.value.trim() })) }),
  }));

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
  /**
   * After a save that failed, the server can have other filters than `saved`: those of a different
   * person, or those of this save when only its answer is lost. The next read makes it sure.
   */
  const [isUnsure, setIsUnsure] = useState(false);
  // Two changes can come before the next render, and a save needs the newest state.
  const newest = useRef<{
    saved?: SavedFilters | undefined;
    changed?: SavedFilters | undefined;
    isUnsure: boolean;
  }>({ isUnsure: false });
  const failures = useRef(0);
  const [saveError, setSaveError] = useState<string>();
  const [readError, setReadError] = useState<string>();
  const [isSaving, setIsSaving] = useState(false);

  const show = useCallback((next: Partial<typeof newest.current>) => {
    newest.current = { ...newest.current, ...next };
    setSaved(newest.current.saved);
    setChanged(newest.current.changed);
    setIsUnsure(newest.current.isUnsure);
  }, []);
  /** Without a wait, because a click on the old filters would change the new ones. */
  const showNow = useCallback(
    (next: Partial<typeof newest.current>) => flushSync(() => show(next)),
    [show],
  );
  const load = useCallback(async () => {
    const before = failures.current;
    try {
      const next = await callServer<SavedFilters>("GET", "/v1/filters");
      // The answer of a save can come before that of an earlier request.
      const { saved } = newest.current;
      if (next.version >= (saved?.version ?? 0)) showNow({ saved: withKeys(next, saved?.filters) });
      // An answer to a question from before the failure proves nothing.
      if (before !== failures.current) return;
      show({ isUnsure: false });
      setReadError(undefined);
    } catch (error) {
      setReadError((error as Error).message);
    }
  }, [callServer, show, showNow]);

  const hasChanges = changed !== undefined;
  useEffect(() => (hasChanges ? askBeforeClose(false) : undefined), [hasChanges]);

  function change(edit: (filters: StoreFilter[]) => StoreFilter[]) {
    setSaveError(undefined);
    const { saved, changed, isUnsure } = newest.current;
    const from = changed ?? saved;
    if (!saved || !from) return;
    const filters = edit(from.filters);
    // A move and its opposite are no change. But during a save, the server gets the first one.
    const isBack = !isSaving && !isUnsure && isSame(filters, saved.filters);
    show(
      isBack
        ? { saved: { ...saved, filters }, changed: undefined }
        : { changed: { ...from, filters } },
    );
  }

  async function save() {
    const { changed } = newest.current;
    if (!changed) return;
    const problem = findProblem(changed.filters);
    setSaveError(problem);
    if (problem) return;
    setIsSaving(true);
    try {
      const sent = withoutSpaces(changed.filters);
      const data = { filters: withoutKeys(sent), basedOn: changed.version };
      const next = await callServer<SavedFilters>("PUT", "/v1/filters", data);
      // The person can make the next change during the save.
      const now = newest.current.changed;
      const later = now && now !== changed ? { ...now, version: next.version } : undefined;
      showNow({ saved: withKeys(next, sent), changed: later, isUnsure: false });
      setReadError(undefined);
    } catch (error) {
      failures.current++;
      show({ isUnsure: true });
      setSaveError(
        isStale(error)
          ? "The filters changed after you opened them, for example by a different person. Your changes are still on the page “Filters”, but they are not saved. “Discard” shows the newest filters."
          : isTooLarge(error)
            ? "The filters are not saved, because they are too large. Remove some values, groups or names in other languages."
            : withoutPlace((error as Error).message),
      );
    } finally {
      setIsSaving(false);
    }
  }

  function discard() {
    setSaveError(undefined);
    // Before the read, because the person can make the next change while it runs.
    show({ changed: undefined });
    void load();
  }

  return {
    filters: (changed ?? saved)?.filters,
    hasChanges,
    /** The merchant saved the filters one time or more. */
    isSaved: (saved?.version ?? 0) > 0,
    isUnsure,
    isSaving,
    saveError,
    setSaveError,
    readError,
    load,
    change,
    save,
    discard,
  };
}
