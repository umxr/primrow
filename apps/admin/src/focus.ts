/** Outside the components, so that React calls it only when the element appears. */
export const focusOn = (element: HTMLElement | null) => element?.focus();

/**
 * For a button that went away with its entry. Without this, the next Tab key starts at the top of the
 * page. The person can also be at a different place already.
 */
export function focusAfter(button: HTMLElement, next: HTMLElement | null | undefined) {
  const { activeElement } = document;
  if (activeElement === button || activeElement === document.body) {
    next?.focus({ preventScroll: true });
  }
}
