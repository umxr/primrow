import { isDecision } from "./decision.ts";
import { StickyBar } from "./sticky-bar.tsx";

export interface DraftBarProps {
  canEdit: boolean;
  isPublished: boolean;
  canPublish: boolean;
  publish: () => void;
  error: string | undefined;
  /** The list has its order also in the Shopify theme. Primrow writes this order later. */
  isInTheme?: boolean;
}

/** Tells if the shoppers have the last changes, and gives them the changes. */
export function DraftBar(props: DraftBarProps) {
  const { canEdit, isPublished, canPublish, publish, error, isInTheme } = props;
  return (
    <StickyBar>
      {error && <p role="alert">{error}</p>}
      <p role="status" className={isPublished ? "" : "note"}>
        {isPublished
          ? isInTheme
            ? "Published. Shoppers see a change of this collection usually in less than a minute."
            : "Published. Shoppers see a change after 10 seconds at most."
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
          onClick={(event) => canPublish && isDecision(event) && publish()}
        >
          Publish
        </button>
      )}
    </StickyBar>
  );
}
