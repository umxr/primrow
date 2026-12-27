import { useSyncExternalStore } from "react";
import type { Action } from "./visitor-rule.ts";

/** The rule of this visitor for one search text. */
export interface OwnRule {
  isOn: boolean;
  giftsFirst: boolean;
  choices: { id: string; title: string; action: Action }[];
}

const NEW: OwnRule = { isOn: false, giftsFirst: true, choices: [] };
/** Only in the memory of this page, so that a rule does not stay and no other person sees it. */
const rules = new Map<string, OwnRule>();
const listeners = new Set<() => void>();
const keyOf = (q: string) => q.trim().toLowerCase();

export const readRule = (q: string) => rules.get(keyOf(q)) ?? NEW;
export function saveRule(q: string, rule: OwnRule) {
  rules.set(keyOf(q), rule);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const useRule = (q: string) =>
  useSyncExternalStore(
    subscribe,
    () => readRule(q),
    () => NEW,
  );
