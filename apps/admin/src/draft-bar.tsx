interface DraftBarProps {
  canEdit: boolean;
  isPublished: boolean;
  canPublish: boolean;
  publish: () => void;
  error: string | undefined;
}

/** Tells if the shoppers have the last changes, and gives them the changes. */
export function DraftBar({ canEdit, isPublished, canPublish, publish, error }: DraftBarProps) {
  return (
    <div className="bar draft">
      {error && <p role="alert">{error}</p>}
      <p role="status" className={isPublished ? "" : "note"}>
        {isPublished
          ? "Published. Shoppers see a change after 10 seconds at most."
          : canPublish && "Shoppers do not see your last changes."}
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
