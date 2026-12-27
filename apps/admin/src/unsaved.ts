const unsaved = new Set<symbol>();
const ask = (event: BeforeUnloadEvent) => event.preventDefault();

/**
 * The browser asks the person before the page closes, until the returned function runs. This is not
 * part of a view, because a person can open a different view before the work is complete.
 */
export function askBeforeClose() {
  const work = Symbol();
  unsaved.add(work);
  window.addEventListener("beforeunload", ask);
  return () => {
    unsaved.delete(work);
    if (unsaved.size === 0) window.removeEventListener("beforeunload", ask);
  };
}
