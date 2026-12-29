import { type FormEvent, useId, useState } from "react";
import { DELETED_COLLECTION, FindCollection, type NamedCollection } from "./collections.tsx";
import { isDecision } from "./decision.ts";
import {
  ACTION_NAMES,
  AVAILABILITY,
  type Condition,
  conditionsOf,
  describe,
  FILTER_NAMES,
  GROUP_ACTIONS,
  type GroupAction,
  IN_COLLECTION,
  type Rule,
} from "./rules.ts";
import type { CallServer } from "./server.ts";

const options = (names: Record<string, string>) =>
  Object.entries(names).map(([value, name]) => (
    <option key={value} value={value}>
      {name}
    </option>
  ));

/** Tells that some collections of a part do nothing. Gives undefined when all of them operate. */
function describeMissing(all: string[], missing: string[]) {
  const { length } = missing;
  if (length === 0) return undefined;
  const which =
    all.length === 1
      ? "This collection is"
      : `${length} of these collections ${length === 1 ? "is" : "are"}`;
  return `${which} not in your store, so the rule does nothing for ${length === 1 ? "it" : "them"}. Did a person delete it in Shopify, or remove it from the Online Store?`;
}

interface ConditionsProps {
  callServer: CallServer;
  rule: Rule;
  canEdit: boolean;
  /** The values that the products of the list have, for each filter. */
  values: Record<string, string[]>;
  /** The titles of the collections in the saved rule. A deleted one has none. */
  collections: Map<string, string>;
  onAdd: (action: GroupAction, condition: Condition) => void;
  onRemove: (action: GroupAction, condition: Condition) => void;
}

/** The parts of the rule that are about many products, such as all products of one vendor. */
export function Conditions(props: ConditionsProps) {
  const { callServer, rule, canEdit, values, collections, onAdd, onRemove } = props;
  const [filter, setFilter] = useState("vendor");
  const [newAction, setNewAction] = useState<GroupAction>("boost");
  /**
   * The page shows a new part before the server gives the title of its collection. These titles are
   * only for the present `collections`, because the next ones have the titles of all saved parts.
   */
  const [selected, setSelected] = useState({ collections, titles: new Map<string, string>() });
  const newTitles = selected.collections === collections ? selected.titles : undefined;
  const id = useId();
  const all = conditionsOf(rule);
  if (!canEdit && all.length === 0) return null;

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    // The Enter key also sends the form without a value, while the person looks for a collection.
    const value = String(data.get("value") ?? "").trim();
    if (value === "") return;
    onAdd(newAction, { filter, values: [value] });
    // The next rule is frequently of the same type.
    const field = form.elements.namedItem("value");
    if (field instanceof HTMLInputElement) field.value = "";
  }
  function addCollection({ id, title }: NamedCollection) {
    setSelected({ collections, titles: new Map(newTitles).set(id, title) });
    onAdd(newAction, { filter, values: [id] });
  }
  const titleOf = (id: string) => collections.get(id) ?? newTitles?.get(id);

  return (
    <>
      <h3 id={id}>Rules for many products</h3>
      {all.length > 0 && (
        <ul aria-labelledby={id} className="rows">
          {all.map(({ action, condition }) => {
            const name = describe(condition, (id) => titleOf(id) ?? DELETED_COLLECTION);
            const text = `${ACTION_NAMES[action]} products with ${name}`;
            const missing =
              condition.filter === IN_COLLECTION
                ? describeMissing(
                    condition.values,
                    condition.values.filter((id) => !titleOf(id)),
                  )
                : undefined;
            return (
              <li key={`${action} ${JSON.stringify(condition)}`}>
                <span>{text}</span>
                {missing && <p className="note">{missing}</p>}
                {canEdit && (
                  <button
                    type="button"
                    aria-label={`Remove: ${text}`}
                    onClick={(event) => isDecision(event) && onRemove(action, condition)}
                  >
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && (
        <form aria-label="Add a rule for many products" onSubmit={add}>
          <label>
            Action{" "}
            <select
              value={newAction}
              onChange={({ target }) => setNewAction(target.value as GroupAction)}
            >
              {GROUP_ACTIONS.map((action) => (
                <option key={action} value={action}>
                  {ACTION_NAMES[action]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Products with{" "}
            <select value={filter} onChange={({ target }) => setFilter(target.value)}>
              {options(FILTER_NAMES)}
            </select>
          </label>
          {filter === IN_COLLECTION ? (
            <FindCollection
              callServer={callServer}
              label="Collection"
              listLabel="Collections to select"
              onSelect={addCollection}
            />
          ) : (
            <>
              <label htmlFor={`${id}-value`}>
                Value{" "}
                {filter === "available" ? (
                  <select id={`${id}-value`} name="value">
                    {options(AVAILABILITY)}
                  </select>
                ) : (
                  // The key empties the field, because a value belongs to one filter.
                  <input
                    key={filter}
                    id={`${id}-value`}
                    name="value"
                    list={`${id}-values`}
                    autoComplete="off"
                    required
                    maxLength={1000}
                  />
                )}
              </label>
              <datalist id={`${id}-values`}>
                {values[filter]?.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              <button type="submit">Add</button>
            </>
          )}
        </form>
      )}
    </>
  );
}
