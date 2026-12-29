import { type FormEvent, useId, useState } from "react";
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
  type Rule,
} from "./rules.ts";

const options = (names: Record<string, string>) =>
  Object.entries(names).map(([value, name]) => (
    <option key={value} value={value}>
      {name}
    </option>
  ));

interface ConditionsProps {
  rule: Rule;
  canEdit: boolean;
  /** The values that the products of the list have, for each filter. */
  values: Record<string, string[]>;
  onAdd: (action: GroupAction, condition: Condition) => void;
  onRemove: (action: GroupAction, condition: Condition) => void;
}

/** The parts of the rule that are about many products, such as all products of one vendor. */
export function Conditions({ rule, canEdit, values, onAdd, onRemove }: ConditionsProps) {
  const [filter, setFilter] = useState("vendor");
  const id = useId();
  const all = conditionsOf(rule);
  if (!canEdit && all.length === 0) return null;

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = String(data.get("value")).trim();
    if (value === "") return;
    onAdd(data.get("action") as GroupAction, { filter, values: [value] });
    // The next rule is frequently of the same type.
    const field = form.elements.namedItem("value");
    if (field instanceof HTMLInputElement) field.value = "";
  }

  return (
    <>
      <h3 id={id}>Rules for many products</h3>
      {all.length > 0 && (
        <ul aria-labelledby={id} className="rows">
          {all.map(({ action, condition }) => {
            const text = `${ACTION_NAMES[action]} products with ${describe(condition)}`;
            return (
              <li key={`${action} ${JSON.stringify(condition)}`}>
                <span>{text}</span>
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
            <select name="action">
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
        </form>
      )}
    </>
  );
}
