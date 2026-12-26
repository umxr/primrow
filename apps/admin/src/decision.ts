import type { KeyboardEvent, MouseEvent } from "react";

/** For a button whose second click cannot be undone. The end of a double click is not a decision. */
export const isDecision = ({ detail }: MouseEvent) => detail < 2;

/** An Enter key that the person holds selects the button again and again. */
export const ignoreHeldKey = (event: KeyboardEvent) => {
  if (event.repeat && event.key === "Enter") event.preventDefault();
};
