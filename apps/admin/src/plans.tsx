import { type FormEvent, useRef, useState } from "react";
import type { View } from "./list.ts";
import type { Rule } from "./rules.ts";
import {
  describeTimes,
  fromField,
  isNow,
  isOver,
  isSameTime,
  momentOf,
  type Times,
  timeOf,
  toField,
} from "./times.ts";

interface TimesFormProps {
  title: string;
  action: string;
  times?: Times;
  onSave: (times: Times) => void;
}
function TimesForm({ title, action, times = {}, onSave }: TimesFormProps) {
  const [error, setError] = useState<string>();
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const [startsAt, endsAt] = [data.get("start"), data.get("end")].map((text) =>
      fromField(String(text)),
    ) as [string, string];
    if (startsAt >= endsAt) return setError("The end must be after the start.");
    setError(undefined);
    onSave({ startsAt, endsAt });
  }
  return (
    <details>
      <summary>{title}</summary>
      <form onSubmit={save}>
        <label>
          Start{" "}
          <input
            type="datetime-local"
            name="start"
            required
            max="9999-12-31T23:59"
            defaultValue={toField(times.startsAt)}
          />
        </label>
        <label>
          End{" "}
          <input
            type="datetime-local"
            name="end"
            required
            max="9999-12-31T23:59"
            defaultValue={toField(times.endsAt)}
          />
        </label>
        <button type="submit">{action}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      <p className="detail">These are times of your computer.</p>
    </details>
  );
}

interface PlansProps {
  view: View;
  canEdit: boolean;
  change: (edit: (rule: Rule) => Rule) => void;
  /** Shows the rule of a plan, or without one the rule for all times. */
  onSelect: (plan: Times | undefined) => void;
}

/** A list has one rule for all times, and one more rule for each plan. */
export function Plans({ view: { wanted, plans, rules }, canEdit, change, onSelect }: PlansProps) {
  const { plan } = wanted;
  const choice = useRef<HTMLSelectElement>(null);
  const place = plan ? plans.findIndex((one) => isSameTime(one, plan)) : -1;
  // A new plan is not in the draft before it has an action.
  const all: Times[] = plan && place < 0 ? [...plans, plan] : plans;
  const selected = plan && place < 0 ? all.length - 1 : place;
  const stateOf = (one: Times) => (isNow(one) ? " (now)" : isOver(one) ? " (ended)" : "");
  const others = plans.filter((one) => isNow(one) && !(plan && isSameTime(one, plan)));
  const moment = plan && momentOf(plan);

  return (
    <div className="plans">
      <label>
        Time of the rule{" "}
        <select
          ref={choice}
          value={selected}
          onChange={({ target }) => onSelect(all[Number(target.value)])}
        >
          <option value={-1}>Always</option>
          {all.map((one, index) => (
            <option key={describeTimes(one)} value={index}>
              {describeTimes(one)}
              {stateOf(one)}
            </option>
          ))}
        </select>
      </label>
      {moment && (
        <p className="note">
          You see the list of {timeOf(moment)}. The products, the prices and the stock are those of
          now.
        </p>
      )}
      {!moment && others.length > 0 && (
        <p className="note">
          The plan “{others.map(describeTimes).join("”, “")}” also operates now. To change it,
          select it above.
        </p>
      )}
      {plan && place < 0 && (
        <p className="note">This plan has no rule yet. Pin, boost, bury or hide a product.</p>
      )}
      {canEdit && !plan && (
        <TimesForm title="Plan a sale" action="Add the plan" onSave={onSelect} />
      )}
      {canEdit && plan && (
        <div className="bar">
          <TimesForm
            // The fields have the times of this plan.
            key={describeTimes(plan)}
            title="Change the times"
            action="Save the times"
            times={plan}
            onSave={(times) => {
              if (rules.own !== undefined && place >= 0) change((rule) => ({ ...rule, ...times }));
              onSelect(times);
              choice.current?.focus();
            }}
          />
          <button
            type="button"
            onClick={() => {
              const { pin, boost, bury, hide, ...lists } = rules.own;
              if (place >= 0) change(() => lists);
              onSelect(undefined);
              // This button goes away.
              choice.current?.focus();
            }}
          >
            Remove the plan
          </button>
        </div>
      )}
    </div>
  );
}
