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

/**
 * Safari does not give the focus to a button that a person clicks, and it takes the focus away from
 * the button that had it. The pages need the focus there: a button that asks for a second click
 * forgets the first one when it loses the focus.
 */
export const focusClickedButtons = () =>
  document.addEventListener("mousedown", (event) => {
    const button = event.target instanceof Element && event.target.closest("button");
    if (!button || button.disabled || event.button !== 0) return;
    // Without this, Safari takes the focus away after this function.
    event.preventDefault();
    // The frame of the focus is only for the keyboard.
    button.focus({ preventScroll: true, focusVisible: false });
  });
