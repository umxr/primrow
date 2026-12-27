import { useEffect, useRef } from "react";

interface DraftBarProps {
  canEdit: boolean;
  isPublished: boolean;
  canPublish: boolean;
  publish: () => void;
  error: string | undefined;
}

/** Tells if the shoppers have the last changes, and gives them the changes. */
export function DraftBar({ canEdit, isPublished, canPublish, publish, error }: DraftBarProps) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The bar covers the top of the page, so the browser must put a control with the focus below it.
    // Its height changes with the text and with the width of the window.
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => {
      root.scrollPaddingTop = `${(bar.current?.offsetHeight ?? 0) + 8}px`;
    });
    if (bar.current) observer.observe(bar.current);
    return () => {
      observer.disconnect();
      root.scrollPaddingTop = "";
    };
  }, []);

  return (
    <div className="bar draft" ref={bar}>
      {error && <p role="alert">{error}</p>}
      <p role="status" className={isPublished ? "" : "note"}>
        {isPublished
          ? "Published. Shoppers see a change after 10 seconds at most."
          : canPublish &&
            (canEdit
              ? "Your store has changes that shoppers do not see. “Publish” sends all of them, also those of other people and other lists."
              : "Your store has changes that shoppers do not see.")}
      </p>
      {canEdit && (
        // With "disabled", the button would lose the focus after the person used it.
        <button
          type="button"
          className="main"
          aria-disabled={!canPublish}
          onClick={() => canPublish && publish()}
        >
          Publish
        </button>
      )}
    </div>
  );
}
