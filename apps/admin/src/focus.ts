/** Outside the components, so that React calls it only when the element appears. */
export const focusOn = (element: HTMLElement | null) => element?.focus();
