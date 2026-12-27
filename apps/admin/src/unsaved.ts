import { useEffect, useRef } from "react";

const unsaved = new Set<symbol>();
/** The part of it that ends without the person. */
const requests = new Set<symbol>();
let waiting: (() => void)[] = [];
const ask = (event: BeforeUnloadEvent) => event.preventDefault();

/**
 * The browser asks the person before the page closes, until the returned function runs. This is not
 * part of a view, because a person can open a different view before the work is complete.
 */
export function askBeforeClose(isRequest = true) {
  const work = Symbol();
  if (isRequest) requests.add(work);
  unsaved.add(work);
  window.addEventListener("beforeunload", ask);
  return () => {
    unsaved.delete(work);
    requests.delete(work);
    if (unsaved.size === 0) window.removeEventListener("beforeunload", ask);
    if (requests.size > 0) return;
    for (const goOn of waiting) goOn();
    waiting = [];
  };
}

/** A new view waits for this, because it must not show the state before the own save of the person. */
export const allSaved = () =>
  new Promise<void>((resolve) => {
    if (requests.size === 0) resolve();
    else waiting.push(resolve);
  });

/**
 * Tells the store about work that failed after the person opened a different view. The view that
 * started the work cannot show the alert then.
 */
export function useLost(onLost: (message: string) => void) {
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  return (message: string) => {
    if (!isOpen.current) onLost(message);
  };
}
