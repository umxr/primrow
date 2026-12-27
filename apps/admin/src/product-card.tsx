import { type DragEvent, useRef } from "react";
import { flushSync } from "react-dom";
import type { Product } from "./list.ts";
import { ACTION_NAMES, type Action, GROUP_ACTIONS } from "./rules.ts";

const TAGS = { pin: "Pinned", boost: "Boosted", bury: "Buried" };

function priceOf({ min, max, currency }: NonNullable<Product["price"]>) {
  const format = new Intl.NumberFormat("en", { style: "currency", currency });
  return `${min === max ? "" : "From "}${format.format(Number(min))}`;
}

export type Side = "before" | "after";
/** Where a dragged product goes. */
export interface Place {
  id: string;
  side: Side;
}

interface CardProps {
  product: Product;
  canEdit: boolean;
  /** The action of the own rule for this one product. */
  action: Action | undefined;
  /** The place between the pinned products of the own rule. */
  isFirst: boolean;
  isLast: boolean;
  /** The side that shows where the dragged product goes. */
  target: Side | undefined;
  onAction: (action: Action | undefined) => void;
  onMove: (step: -1 | 1) => void;
  onDrag: (isDragged: boolean) => void;
  onTarget: (side: Side) => void;
  onDrop: (side: Side) => void;
}

/** Shows one product as a shopper gets it, and the actions for it. */
export function ProductCard(props: CardProps) {
  const { product, canEdit, action, isFirst, isLast, target } = props;
  const { title, image, available, price, rule } = product;
  const earlier = useRef<HTMLButtonElement>(null);
  const later = useRef<HTMLButtonElement>(null);

  function move(step: -1 | 1) {
    // A button that the browser disables loses the focus, so the other button must get it now.
    flushSync(() => props.onMove(step));
    const [own, other] = step < 0 ? [earlier, later] : [later, earlier];
    if (own.current?.disabled) other.current?.focus();
  }
  const sideOf = ({ clientX, currentTarget }: DragEvent): Side => {
    const { left, width } = currentTarget.getBoundingClientRect();
    return clientX <= left + width / 2 ? "before" : "after";
  };
  const dragging = canEdit && {
    draggable: true,
    onDragStart: ({ dataTransfer }: DragEvent) => {
      dataTransfer.effectAllowed = "move";
      // Firefox starts no drag without data.
      dataTransfer.setData("text/plain", title);
      props.onDrag(true);
    },
    onDragEnd: () => props.onDrag(false),
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      props.onTarget(sideOf(event));
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      props.onDrop(sideOf(event));
    },
  };

  return (
    <li className={`card ${target ?? ""}`} {...dragging}>
      <div className="picture">
        {image && (
          <img
            src={image.url}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            draggable={false}
          />
        )}
      </div>
      <h4>{title}</h4>
      <p className="detail">
        {price ? priceOf(price) : "No price"}
        {!available && <span className="tag">Sold out</span>}
        {rule && <span className={`tag ${rule}`}>{TAGS[rule]}</span>}
      </p>
      {canEdit && (
        <div className="controls">
          <select
            aria-label={`Rule for ${title}`}
            value={action ?? ""}
            onChange={({ target }) => props.onAction((target.value as Action) || undefined)}
          >
            <option value="">No rule</option>
            {(["pin", ...GROUP_ACTIONS] as const).map((action) => (
              <option key={action} value={action}>
                {ACTION_NAMES[action]}
              </option>
            ))}
          </select>
          {action === "pin" && (
            <>
              <button
                ref={earlier}
                type="button"
                aria-label={`Move ${title} earlier`}
                disabled={isFirst}
                onClick={() => move(-1)}
              >
                ←
              </button>
              <button
                ref={later}
                type="button"
                aria-label={`Move ${title} later`}
                disabled={isLast}
                onClick={() => move(1)}
              >
                →
              </button>
            </>
          )}
        </div>
      )}
    </li>
  );
}
