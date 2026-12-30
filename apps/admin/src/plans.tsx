import { type FormEvent, type MouseEvent, useRef, useState } from "react";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import type { View } from "./list.ts";
import { hasAction, type Rule } from "./rules.ts";
import {
  describeTimes,
  fromField,
  isInOrder,
  isNow,
  isOver,
  isPlan,
  isSameTime,
  momentOf,
  type Times,
  timeOf,
  timesOf,
  toField,
} from "./times.ts";

interface TimesFormProps {
  title: string;
  action: string;
  times?: Times;
  /** The plans that already have their times. */
  taken?: Times[];
  onSave: (times: Times) => void;
}
function TimesForm({ title, action, times = {}, taken = [], onSave }: TimesFormProps) {
  const [error, setError] = useState<string>();
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const startsAt = fromField(String(data.get("start")), times.startsAt);
    const endsAt = fromField(String(data.get("end")), times.endsAt);
    const next = timesOf({ ...(startsAt && { startsAt }), ...(endsAt && { endsAt }) });
    if (!isInOrder(next)) return setError("The end must be after the start.");
    if (taken.some((one) => isSameTime(one, next))) {
      return setError("This list has a different plan with these times.");
    }
    setError(undefined);
    onSave(next);
  }
  /** A program can make a plan without a start or without an end. */
  const isRequired = (time: string | undefined) => Boolean(time) || !isPlan(times);
  return (
    <details>
      <summary>{title}</summary>
      <form onSubmit={save}>
        <label>
          Start{" "}
          <input
            type="datetime-local"
            name="start"
            required={isRequired(times.startsAt)}
            max="9999-12-31T23:59"
            defaultValue={toField(times.startsAt)}
          />
        </label>
        <label>
          End{" "}
          <input
            type="datetime-local"
            name="end"
            required={isRequired(times.endsAt)}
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

interface EditPlanProps {
  plan: Times;
  others: Times[];
  own: Rule;
  change: PlansProps["change"];
  /** The plan has these times now, or none when the person removed it. */
  onDone: (times: Times | undefined) => void;
}
function EditPlan({ plan, others, own, change, onDone }: EditPlanProps) {
  const [isSelected, setIsSelected] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  function remove(event: MouseEvent) {
    // A plan without a rule is not in the draft, so nothing can get lost.
    if (hasAction(own)) {
      if (!isSelected) return setIsSelected(true);
      if (!isDecision(event)) return;
      change(({ pin, boost, bury, hide, ...lists }) => lists);
    }
    onDone(undefined);
  }
  return (
    <div className="bar">
      <TimesForm
        title="Change the times"
        action="Save the times"
        times={plan}
        taken={others}
        onSave={(times) => {
          if (hasAction(own)) change(({ startsAt, endsAt, ...rule }) => ({ ...rule, ...times }));
          onDone(times);
        }}
      />
      <div className="buttons">
        <button ref={button} type="button" onKeyDown={ignoreHeldKey} onClick={remove}>
          {isSelected ? "Confirm: remove" : "Remove"} the plan
        </button>
        {isSelected && (
          <button
            type="button"
            onClick={() => {
              setIsSelected(false);
              button.current?.focus();
            }}
          >
            Keep the plan
          </button>
        )}
      </div>
    </div>
  );
}

const keyOf = ({ startsAt, endsAt }: Times) => JSON.stringify([startsAt, endsAt]);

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
  function select(times: Times | undefined) {
    onSelect(times);
    // The button with the focus goes away.
    choice.current?.focus();
  }

  return (
    <div className="plans">
      <label>
        Time of the rule{" "}
        <select
          ref={choice}
          value={selected}
          onChange={({ target }) => {
            const plan = all[Number(target.value)];
            onSelect(plan && timesOf(plan));
          }}
        >
          <option value={-1}>Always</option>
          {all.map((one, index) => (
            <option key={keyOf(one)} value={index}>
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
      {plan && !hasAction(rules.own) && (
        <p className="note">
          This plan has no rule yet
          {canEdit
            ? ", and Primrow saves it only with a rule. Pin, boost, bury or hide products below. Then click “Publish”."
            : "."}
        </p>
      )}
      {canEdit && !plan && <TimesForm title="Plan a sale" action="Add the plan" onSave={select} />}
      {canEdit && plan && (
        <EditPlan
          // The fields and the question belong to this plan. A rule for a market can have the same times.
          key={JSON.stringify([wanted.isForMarket && wanted.market, keyOf(plan)])}
          plan={plan}
          others={plans.filter((one) => !isSameTime(one, plan))}
          own={rules.own}
          change={change}
          onDone={select}
        />
      )}
    </div>
  );
}
