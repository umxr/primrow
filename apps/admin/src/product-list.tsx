import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useAnswer } from "./answer.ts";
import { Conditions } from "./conditions.tsx";
import {
  hasMore,
  type Market,
  type Preview,
  type useList,
  type View,
  type Wanted,
} from "./list.ts";
import { Plans } from "./plans.tsx";
import { type Place, ProductCard } from "./product-card.tsx";
import { RuleMarket } from "./rule-market.tsx";
import {
  type Action,
  actionOf,
  addCondition,
  hiddenBy,
  nameOf,
  pinBeside,
  type Rule,
  removeCondition,
  setAction,
} from "./rules.ts";
import type { CallServer } from "./server.ts";

interface NamedListProps {
  title: string;
  ids: string[];
  nameOf: (id: string) => string;
  /** The word on the button. A viewer gets no button. */
  action: string | undefined;
  onAction: (id: string) => void;
  children?: ReactNode;
}

/** Products that the shoppers do not see in the list. */
function NamedList({ title, ids, nameOf, action, onAction, children }: NamedListProps) {
  if (ids.length === 0) return null;
  return (
    <>
      <h3>{title}</h3>
      {children}
      <ul aria-label={title} className="rows">
        {ids.map((id) => (
          <li key={id}>
            <span>{nameOf(id)}</span>
            {action && (
              <button
                type="button"
                aria-label={`${action} ${nameOf(id)}`}
                onClick={() => onAction(id)}
              >
                {action}
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

interface PinAnotherProps {
  callServer: CallServer;
  locale: string;
  market: string;
  isPinned: (id: string) => boolean;
  onPin: (id: string) => void;
}

/** A pinned product does not need the words of a search, so the person can find it by others. */
function PinAnother({ callServer, locale, market, isPinned, onPin }: PinAnotherProps) {
  const [text, setText] = useState("");
  const query = new URLSearchParams({ q: text.trim(), locale, market, limit: "5" });
  const path = text.trim() ? `/v1/preview/search?${query}` : undefined;
  const { data, error } = useAnswer<Preview>(callServer, path);
  return (
    <>
      <p>
        <label>
          Pin another product{" "}
          <input
            type="search"
            autoComplete="off"
            maxLength={200}
            value={text}
            onChange={({ target }) => setText(target.value)}
          />
        </label>
      </p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <ul className="results" aria-label="Products to pin">
          {data.products
            .filter(({ id }) => !isPinned(id))
            .map(({ id, title }) => (
              <li key={id}>
                <button type="button" onClick={() => onPin(id)}>
                  Pin {title}
                </button>
              </li>
            ))}
        </ul>
      )}
    </>
  );
}

interface ProductListProps extends Pick<ReturnType<typeof useList>, "change" | "isBusy"> {
  callServer: CallServer;
  locale: string;
  canEdit: boolean;
  markets: Market[];
  view: View;
  /** The state of the draft, and the button to publish it. */
  children: ReactNode;
  onMore: () => void;
  /** Selects a different rule of this list. */
  onRule: (part: Pick<Wanted, "plan" | "isForMarket">) => void;
}

/** One collection or one search, and all that its rule does. */
export function ProductList(props: ProductListProps) {
  const { callServer, locale, canEdit, view, change, isBusy, children, onMore, onRule } = props;
  const { products, total, rules, others, collections, wanted, values } = view;
  const { own, shared } = rules;
  const fixed = shared.filter((rule) => !view.selectable.includes(rule));
  const [dragged, setDragged] = useState<string>();
  const [target, setTarget] = useState<Place>();
  const heading = useRef<HTMLHeadingElement>(null);

  const titles = new Map(products.map(({ id, title }) => [id, title]));
  const titleOf = (id: string) => titles.get(id) ?? others.get(id)?.title ?? `Deleted (${id})`;
  const pinned = own.pin ?? [];
  /** The pinned products that the person can see now. */
  const visible = pinned.filter((id) => titles.has(id));

  /** An element with the focus can go away after a change. The next Tab key must not start at the top. */
  const nextFocus = useRef<typeof heading>(undefined);
  const end = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (!nextFocus.current || document.activeElement !== document.body) return;
    nextFocus.current.current?.focus({ preventScroll: true });
    nextFocus.current = undefined;
  });
  function edit(next: (rule: Rule) => Rule) {
    nextFocus.current = document.activeElement === document.body ? undefined : heading;
    change(next);
  }
  const act = (id: string, action: Action | undefined) =>
    edit((rule) => setAction(rule, id, action));

  function move(id: string, step: -1 | 1) {
    const other = visible[visible.indexOf(id) + step];
    if (other) edit((rule) => pinBeside(rule, id, step < 0 ? "before" : "after", other));
  }
  function drop({ id: other, side }: Place) {
    const id = dragged;
    setDragged(undefined);
    setTarget(undefined);
    if (id === undefined || id === other) return;
    if (visible.includes(other)) edit((rule) => pinBeside(rule, id, side, other));
    // Only the pinned products have a fixed place, so a different place takes the pin away.
    else act(id, pinned.includes(id) ? undefined : "pin");
  }

  return (
    <section aria-labelledby="list" aria-busy={isBusy}>
      <h2 id="list" ref={heading} tabIndex={-1}>
        {nameOf(wanted.list)}
      </h2>
      {children}
      <RuleMarket
        {...{ view, canEdit, markets: props.markets }}
        onSelect={(isForMarket) => onRule({ isForMarket })}
      />
      <Plans {...{ view, canEdit, change }} onSelect={(plan) => onRule({ plan })} />
      {view.redirect && (
        <p className="note">
          Shoppers go to {view.redirect} for this text, and do not see these products.
        </p>
      )}
      {view.partial && (
        <p className="note">No product has all words, so these have only some of them.</p>
      )}
      {fixed.length > 0 && (
        <p className="note">
          Other rules also operate here, and you cannot change them on this page:{" "}
          {fixed.map(({ name }) => name ?? "a rule without a name").join(", ")}.
        </p>
      )}
      <p className="detail">
        {products.length < total
          ? `${products.length.toLocaleString("en")} of ${total.toLocaleString("en")} products`
          : `${total.toLocaleString("en")} ${total === 1 ? "product" : "products"}`}
        {canEdit &&
          ". Drag a product to the front, or select its rule. Pinned products come first."}
      </p>
      {products.length === 0 && <p>No product is in this list.</p>}
      <ul aria-label="Products" className="cards">
        {products.map((product) => {
          const { id } = product;
          return (
            <ProductCard
              key={id}
              {...{ product, canEdit }}
              action={actionOf(own, id)}
              isFirst={visible[0] === id}
              isLast={visible.at(-1) === id}
              target={target?.id === id && dragged !== id ? target.side : undefined}
              onAction={(action) => act(id, action)}
              onMove={(step) => move(id, step)}
              onDrag={(isDragged) => {
                setDragged(isDragged ? id : undefined);
                setTarget(undefined);
              }}
              onTarget={(side) => {
                if (target?.id !== id || target.side !== side) setTarget({ id, side });
              }}
              onDrop={(side) => drop({ id, side })}
            />
          );
        })}
      </ul>
      {hasMore(view) ? (
        <button
          type="button"
          onClick={() => {
            nextFocus.current = end;
            onMore();
          }}
        >
          Show more products
        </button>
      ) : (
        wanted.pages > 1 && (
          <p className="detail" ref={end} tabIndex={-1}>
            {products.length < total
              ? "This page cannot show more products."
              : "These are all products."}
          </p>
        )
      )}
      {canEdit && "text" in wanted.list && (
        <PinAnother
          {...{ callServer, locale }}
          market={wanted.market}
          isPinned={(id) => pinned.includes(id)}
          onPin={(id) => act(id, "pin")}
        />
      )}
      <NamedList
        title="Pinned, but not in this list"
        ids={pinned.filter((id) => !titles.has(id))}
        nameOf={titleOf}
        action={canEdit ? "Remove" : undefined}
        onAction={(id) => act(id, undefined)}
      >
        <p className="detail">
          These products are drafts, are not in this market or collection, or a rule hides them.
          They get their place when a shopper can see them.
        </p>
      </NamedList>
      <NamedList
        title="Hidden products"
        ids={hiddenBy(own)}
        nameOf={titleOf}
        action={canEdit ? "Show" : undefined}
        onAction={(id) => act(id, undefined)}
      />
      <Conditions
        rule={own}
        {...{ callServer, canEdit, values, collections }}
        onAdd={(action, condition) => edit((rule) => addCondition(rule, action, condition))}
        onRemove={(action, condition) => edit((rule) => removeCondition(rule, action, condition))}
      />
    </section>
  );
}
