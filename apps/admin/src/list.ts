import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { readTitles } from "./collections.tsx";
import {
  collectionsIn,
  type Draft,
  hiddenBy,
  joinRules,
  type List,
  type ListRules,
  type Places,
  plansOf,
  type Rule,
  splitRules,
} from "./rules.ts";
import { type CallServer, isStale, textOfFailedSave } from "./server.ts";
import { type Limits, momentOf, type Times } from "./times.ts";
import { allSaved, askBeforeClose, useLost } from "./unsaved.ts";

export interface Market {
  id: string;
  currency: string;
  countries: string[];
}
const MAX_COUNTRIES = 5;

/** A market has no name here, so its currency and its countries tell it. */
export function labelOf({ currency, countries }: Market) {
  const more = countries.length - MAX_COUNTRIES;
  const names = countries.toSorted().slice(0, MAX_COUNTRIES).join(", ");
  return `${currency}: ${names}${more > 0 ? ` and ${more} more` : ""}`;
}

export interface StoreFacts {
  locale: string;
  isStopped: boolean;
  markets: Market[];
}

export interface Product {
  id: string;
  title: string;
  image?: { url: string };
  available: boolean;
  price?: { min: string; max: string; currency: string };
  /** The action of a rule that gives the product its place. */
  rule?: "pin" | "boost" | "bury";
}
export interface Preview {
  products: Product[];
  total: number;
  partial?: true;
  redirect?: string;
  filters?: {
    filter: string;
    values?: { value: string; label: string; count: number }[];
    /** Only for the price and for a number. */
    min?: number;
    max?: number;
  }[];
  draft: { version: number } & Places;
}
export interface NamedProduct {
  id: string;
  title: string;
  isPublished: boolean;
}

/** What a person wants to see. */
export interface Wanted {
  list: List;
  market: string;
  pages: number;
  /** The rule of this plan, and the list at a time when it operates. */
  plan?: Times | undefined;
  /** The rule for only the shoppers of this market, and not the one for all markets. */
  isForMarket?: boolean;
}

/** The products and the rules of one version of the draft. */
export interface View extends Omit<Preview, "draft" | "filters"> {
  wanted: Wanted;
  draft: Draft;
  rules: ListRules;
  /** The rules for this list and these shoppers only, which have a start or an end. */
  plans: Rule[];
  /** The rules that the person can select here and then change. */
  selectable: Rule[];
  /** The products of the own rule that are not in the list. */
  others: Map<string, NamedProduct>;
  /** The titles of the collections in the conditions of the own rule. A deleted one has none. */
  collections: Map<string, string>;
  /** The values that the products of the list have, for example those of "vendor". */
  values: Record<string, string[]>;
}

const PAGE_SIZE = 100;
/** The server gives no products after this one. */
const MAX_PRODUCTS = 10_000;
const MAX_NAMED = 100;
const MAX_PINNED = 50;
/** A different person can save between two answers of the server. */
const MAX_TRIES = 3;
export const COUNTED = ["vendor", "tag", "type"];

export const hasMore = ({ products, total, wanted }: View) =>
  products.length < total && wanted.pages * PAGE_SIZE < MAX_PRODUCTS;

async function readNames(callServer: CallServer, ids: string[]) {
  const names = new Map<string, NamedProduct>();
  for (let start = 0; start < ids.length; start += MAX_NAMED) {
    const query = new URLSearchParams(
      ids.slice(start, start + MAX_NAMED).map((id) => ["id", id] as [string, string]),
    );
    const path = `/v1/products?${query}`;
    const { products } = await callServer<{ products: NamedProduct[] }>("GET", path);
    for (const product of products) names.set(product.id, product);
  }
  return names;
}

async function readView(callServer: CallServer, locale: string, wanted: Wanted): Promise<View> {
  const { list, market, pages, plan, isForMarket } = wanted;
  const query = new URLSearchParams({ locale, market, limit: String(PAGE_SIZE) });
  if ("text" in list) query.set("q", list.text);
  const moment = plan && momentOf(plan);
  if (moment) query.set("at", moment);
  const path =
    "text" in list ? "search" : `collections/${encodeURIComponent(list.collection)}/products`;
  const counts = COUNTED.map((name) => `&count=${name}`).join("");
  const readPage = (page: number) =>
    callServer<Preview>(
      "GET",
      `/v1/preview/${path}?${query}&page=${page}${page === 1 ? counts : ""}`,
    );

  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const [draft, first] = await Promise.all([
      callServer<Draft>("GET", "/v1/rules/draft"),
      readPage(1),
    ]);
    const all = [first];
    // One after the other, because the server limits the searches of one store at the same time.
    for (let page = 2; page <= pages && (page - 1) * PAGE_SIZE < first.total; page++) {
      all.push(await readPage(page));
    }
    if (all.some((preview) => preview.draft.version !== draft.version)) continue;

    const { draft: used, filters = [], ...rest } = first;
    const [forAll, forOne] = [{}, { markets: [market] }];
    const plansFor = (limits: Limits) =>
      plansOf(draft.rules, [...used.rules, ...used.otherTimes], limits);
    const limits = isForMarket ? forOne : forAll;
    const rules = splitRules(draft.rules, used, list, { ...limits, ...plan });
    const plans = plansFor(limits);
    const selectable = [forAll, forOne].flatMap((limits) => [
      splitRules(draft.rules, used, list, limits).own,
      ...plansFor(limits),
    ]);
    const products = all.flatMap((preview) => preview.products);
    const inList = new Set(products.map(({ id }) => id));
    const missing = [...(rules.own.pin ?? []), ...hiddenBy(rules.own)].filter(
      (id) => !inList.has(id),
    );
    const [others, collections] = await Promise.all([
      readNames(callServer, missing),
      readTitles(callServer, collectionsIn(rules.own)),
    ]);
    const values = Object.fromEntries(
      filters.map(({ filter, values = [] }) => [
        filter.replace(/^filter\./, ""),
        values.map(({ value }) => value),
      ]),
    );
    return {
      ...{ ...rest, products, wanted, draft, rules, plans, selectable },
      ...{ others, collections, values },
    };
  }
  throw new Error("The rules change too often now. Try again.");
}

/**
 * Shows a list and saves each change of its own rule. The requests go one after the other, because
 * each save names the version that the save before it made.
 */
export function useList(
  callServer: CallServer,
  locale: string,
  wanted: Wanted | undefined,
  onLost: (message: string) => void,
) {
  const [view, setView] = useState<View>();
  /** The own rule with changes that `view` does not have yet. */
  const [changed, setChanged] = useState<Rule>();
  const [error, setError] = useState<string>();
  /** About a change that the server did not save. It stays until the person makes a change. */
  const [lost, setLost] = useState<string>();
  const [waiting, setWaiting] = useState(0);

  // The work in the queue needs the values of its own time, and not those of a render.
  const queue = useRef(Promise.resolve());
  const newest = useRef<{ wanted?: Wanted | undefined; own?: Rule | undefined; unsaved: boolean }>({
    unsaved: false,
  });
  const version = useRef(0);
  /** The version that the last save of this page made. */
  const saved = useRef(0);
  const failures = useRef(0);
  /** The failures that the page showed. */
  const shownFailures = useRef(0);
  const tellLost = useLost(onLost);
  // Only the work of a different view, because the work of this one is in the queue.
  const [earlier] = useState(allSaved);

  const enqueue = useCallback((work: () => Promise<void>) => {
    setWaiting((count) => count + 1);
    queue.current = queue.current
      .then(work)
      // Before the next click, because the page can show the new rules already.
      .catch((error: Error) => flushSync(() => setError(error.message)))
      .finally(() => setWaiting((count) => count - 1));
  }, []);

  const load = useCallback(async () => {
    await earlier;
    const { wanted } = newest.current;
    if (!wanted) return;
    const next = await readView(callServer, locale, wanted);
    // A later request in the queue brings the state that the person waits for.
    if (newest.current.wanted !== wanted || newest.current.unsaved) return;
    version.current = next.draft.version;
    newest.current.own = undefined;
    // Without a wait, because a click on the old list would go into the new version of the draft.
    flushSync(() => {
      setView(next);
      setChanged(undefined);
    });
  }, [callServer, locale, earlier]);

  useEffect(() => {
    newest.current.wanted = wanted;
    if (!wanted) return;
    setError(undefined);
    setLost(undefined);
    enqueue(load);
  }, [wanted, enqueue, load]);

  function change(edit: (rule: Rule) => Rule) {
    if (!view) return;
    const before = newest.current.own ?? view.rules.own;
    const own = edit(before);
    if (own === before) return;
    if ((own.pin?.length ?? 0) > MAX_PINNED) {
      setError(`A list can have ${MAX_PINNED} pinned products at most.`);
      return;
    }
    const failuresBefore = failures.current;
    newest.current.own = own;
    newest.current.unsaved = true;
    setChanged(own);
    setError(undefined);
    setLost(undefined);
    const isDone = askBeforeClose();
    enqueue(async () => {
      // This change contains the one that failed.
      if (failures.current !== failuresBefore) return isDone();
      const { version: _, published: __, ...rest } = view.draft;
      const rules = joinRules({ ...view.rules, own });
      try {
        const data = { ...rest, rules, basedOn: version.current };
        saved.current = (await callServer<Draft>("PUT", "/v1/rules/draft", data)).version;
        version.current = saved.current;
      } catch (error) {
        failures.current++;
        newest.current = { ...newest.current, own: undefined, unsaved: false };
        setChanged(undefined);
        // Also when only the answer is lost, because the server can have saved the change.
        const isRead = await load().then(
          () => true,
          () => false,
        );
        shownFailures.current++;
        const text = isStale(error)
          ? "A different person changed the rules at the same time, so your last changes are not saved. Look at the new rules, then make your changes again."
          : textOfFailedSave(error);
        tellLost(text);
        // Before the next click, because the page shows the new rules already.
        return flushSync(() => {
          // Without the read, the page possibly shows a list that the person left.
          setError(isRead ? undefined : text);
          setLost(text);
        });
      } finally {
        isDone();
      }
      // The list comes after the last change.
      if (newest.current.own !== own) return;
      newest.current.unsaved = false;
      await load();
    });
  }

  function publish() {
    if (!view) return;
    const before = shownFailures.current;
    // A different person can save before the request, and this person did not see that version.
    const seen = newest.current.own ? undefined : view.draft.version;
    setError(undefined);
    const isDone = askBeforeClose();
    enqueue(async () => {
      // The person wanted to publish a change that the server did not save.
      if (shownFailures.current !== before) return isDone();
      try {
        await callServer("POST", "/v1/rules/publish", { version: seen ?? saved.current });
      } catch (error) {
        const text = isStale(error)
          ? "A different person changed the rules, so nothing is published. Look at the list, then publish again."
          : (error as Error).message;
        if (isStale(error)) await load().catch(() => {});
        // The person can open a different view during the read.
        tellLost(text);
        throw new Error(text);
      } finally {
        isDone();
      }
      await load();
    });
  }

  return {
    view: view && { ...view, rules: { ...view.rules, own: changed ?? view.rules.own } },
    isPublished: view !== undefined && !changed && view.draft.published,
    /** Without a rule, there is nothing to publish. */
    canPublish:
      changed !== undefined ||
      (view !== undefined && !view.draft.published && view.draft.version > 0),
    error: error ?? lost,
    /** The error is only about a lost change. The page has the list that the person selected, or it comes. */
    isLost: error === undefined && lost !== undefined,
    isBusy: waiting > 0,
    change,
    publish,
  };
}
