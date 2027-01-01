import { type MouseEvent, useId, useRef, useState } from "react";
import { useAnswer } from "./answer.ts";
import { ignoreHeldKey, isDecision } from "./decision.ts";
import { useDraft } from "./draft.ts";
import { DraftBar } from "./draft-bar.tsx";
import { EntryForm } from "./entry-form.tsx";
import {
  canGroup,
  changeGroup,
  changeGroups,
  describeValues,
  type Group,
  kindOf,
  labelOf,
  moveFilter,
  type StoreFilter,
} from "./filters.ts";
import { focusAfter } from "./focus.ts";
import type { Preview, StoreFacts } from "./list.ts";
import { type CallServer, PageRefusal } from "./server.ts";
import { useOrder } from "./theme-order.tsx";

/** The limit of the server. */
const MAX_FILTERS = 25;
const KINDS = ["All products", "Options", "Metafields"];

/** Gives false when the server did not save the change. */
type Change<T> = (edit: (before: T) => T) => Promise<boolean>;

/**
 * A button that changes one thing. The next entry can come below the mouse, or get the focus, before
 * the person sees it. So one click or one key makes only one change.
 */
const decideWith = (act: (button: HTMLButtonElement) => void) => ({
  onKeyDown: ignoreHeldKey,
  onClick: (event: MouseEvent<HTMLButtonElement>) => {
    if (isDecision(event)) act(event.currentTarget);
  },
});

interface ChipsProps {
  /** The key and the text of each entry. */
  all: [key: string, text: string][];
  group: string;
  onRemove: ((key: string, button: HTMLButtonElement) => void) | undefined;
}
function Chips({ all, group, onRemove }: ChipsProps) {
  if (all.length === 0) return null;
  return (
    <ul className="values">
      {all.map(([key, text]) => (
        <li key={key}>
          <span>{text}</span>{" "}
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove ${text} from ${group}`}
              {...decideWith((button) => onRemove(key, button))}
            >
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function isLanguage(text: string) {
  try {
    return Intl.getCanonicalLocales(text.trim()).length === 1;
  } catch {
    return false;
  }
}

function NameField({ value }: { value?: string }) {
  return (
    <label>
      Name{" "}
      <input
        name="name"
        required
        pattern=".*\S.*"
        autoComplete="off"
        maxLength={255}
        defaultValue={value}
      />
    </label>
  );
}

/** Proposes the values of the products that are in no group. */
function ValueField({ proposed }: { proposed: string[] }) {
  const id = useId();
  return (
    <>
      <label>
        Value{" "}
        <input
          name="value"
          required
          pattern=".*\S.*"
          autoComplete="off"
          maxLength={255}
          list={id}
        />
      </label>
      <datalist id={id}>
        {proposed.map((one) => (
          <option key={one} value={one} />
        ))}
      </datalist>
    </>
  );
}
/** A value of a product can have spaces around it. */
const toValue = (text: string, proposed: string[]) =>
  proposed.includes(text) ? text : text.trim();

interface GroupFieldsProps {
  group: Group;
  canEdit: boolean;
  proposed: string[];
  onChange: Change<Group>;
  onRename: (name: string) => Promise<boolean>;
  onRemove: (button: HTMLButtonElement) => void;
}
function GroupFields(props: GroupFieldsProps) {
  const { group, canEdit, proposed, onChange, onRename, onRemove } = props;
  const { value: name, labels = {}, values } = group;
  const fields = useRef<HTMLFieldSetElement>(null);
  const field = (name: string) => fields.current?.querySelector<HTMLElement>(`[name=${name}]`);

  async function removeValue(value: string, button: HTMLButtonElement) {
    const isRemoved = await onChange((group) => {
      const values = group.values.filter((one) => one !== value);
      if (values.length > 0) return { ...group, values };
      throw new PageRefusal(
        "A group must have one value or more. Add a different value first, or remove the group.",
      );
    });
    if (isRemoved) focusAfter(button, field("value"));
  }
  async function removeLabel(locale: string, button: HTMLButtonElement) {
    const isRemoved = await onChange(({ labels = {}, ...group }) => {
      const { [locale]: _, ...others } = labels;
      return Object.keys(others).length > 0 ? { ...group, labels: others } : group;
    });
    if (isRemoved) focusAfter(button, field("locale"));
  }
  const valueChips = (
    <Chips
      all={values.map((one) => [one, one])}
      group={name}
      onRemove={canEdit ? removeValue : undefined}
    />
  );
  const labelChips = (
    <Chips
      all={Object.entries(labels).map(([locale, text]) => [locale, `${locale}: ${text}`])}
      group={name}
      onRemove={canEdit ? removeLabel : undefined}
    />
  );
  if (!canEdit) {
    return (
      <fieldset>
        <legend>{name}</legend>
        {valueChips}
        {labelChips}
      </fieldset>
    );
  }

  return (
    <fieldset ref={fields}>
      <legend>{name}</legend>
      <div className="bar">
        <EntryForm
          name={`Name of ${name}`}
          action="Rename"
          actionLabel={`Rename ${name}`}
          onAdd={(read) => onRename(read("name").trim())}
        >
          <NameField value={name} />
        </EntryForm>
        <button type="button" aria-label={`Remove the group ${name}`} {...decideWith(onRemove)}>
          Remove group
        </button>
      </div>
      {valueChips}
      <EntryForm
        name={`Add a value to ${name}`}
        actionLabel={`Add the value to ${name}`}
        onAdd={(read) => {
          const value = toValue(read("value"), proposed);
          return onChange((group) => ({
            ...group,
            values: [...new Set([...group.values, value])],
          }));
        }}
      >
        <ValueField proposed={proposed} />
      </EntryForm>
      {labelChips}
      <EntryForm
        name={`Add a language to ${name}`}
        actionLabel={`Add the language to ${name}`}
        onAdd={(read) => {
          const [locale = ""] = Intl.getCanonicalLocales(read("locale").trim());
          return onChange((group) => ({
            ...group,
            labels: { ...group.labels, [locale]: read("text").trim() },
          }));
        }}
      >
        <label>
          Language{" "}
          <input
            name="locale"
            required
            autoComplete="off"
            placeholder="fr"
            size={6}
            pattern="\s*[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*\s*"
            title="The code of the language, such as fr or pt-BR"
            // The pattern accepts codes that no browser and no server knows, such as "en-12".
            onInput={({ currentTarget: field }) =>
              field.setCustomValidity(
                field.value.trim() === "" || isLanguage(field.value)
                  ? ""
                  : "Write the code of the language, such as fr or pt-BR",
              )
            }
          />
        </label>
        <label>
          Name in this language{" "}
          <input name="text" required pattern=".*\S.*" autoComplete="off" maxLength={255} />
        </label>
      </EntryForm>
    </fieldset>
  );
}

/** The place where the preview searches: the first market, in the default language. */
type PlaceOfPreview = { locale: string; market: string } | undefined;
const previewPath = (place: PlaceOfPreview, count: string) =>
  place && `/v1/preview/search?${new URLSearchParams({ ...place, limit: "1", count })}`;

interface GroupsProps {
  callServer: CallServer;
  place: PlaceOfPreview;
  filter: StoreFilter;
  canEdit: boolean;
  onChange: Change<Group[]>;
  setError: (error: string) => void;
}
function Groups(props: GroupsProps) {
  const { callServer, place, filter, canEdit, onChange, setError } = props;
  const { name, groups = [] } = filter;
  const [isOpen, setIsOpen] = useState(false);
  const all = useRef<HTMLDetailsElement>(null);
  const label = labelOf(name);

  // The count of one filter by its name has the exact values, and not the groups.
  const { data, error } = useAnswer<Preview>(
    callServer,
    isOpen && canEdit ? previewPath(place, name) : undefined,
  );
  // A product with the name of the group as its value is also in the group.
  const used = new Set(groups.flatMap(({ value, values }) => [value, ...values]));
  const proposed = (data?.filters?.[0]?.values ?? [])
    .map(({ value }) => value)
    .filter((value) => !used.has(value));

  /** The server also refuses these groups, but it tells only their place in the request. */
  function isFree(value: string) {
    const isTaken = groups.some((group) => group.value === value);
    if (isTaken) setError(`“${label}” already has the group “${value}”.`);
    return !isTaken;
  }
  async function rename(from: string, to: string) {
    if (from === to) return true;
    if (!isFree(to)) return false;
    const isDone = await onChange((groups) =>
      changeGroup(groups, from, (group) => ({ ...group, value: to })),
    );
    // The page shows the new name as a new group, and the field with the focus goes away.
    if (isDone && document.activeElement === document.body) {
      const fields = [...(all.current?.querySelectorAll("fieldset") ?? [])];
      const group = fields.find((one) => one.querySelector("legend")?.textContent === to);
      group?.querySelector<HTMLElement>("[name=name]")?.focus({ preventScroll: true });
    }
    return isDone;
  }

  return (
    <details ref={all} onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}>
      <summary>
        Groups of {label}
        {groups.length > 0 && ` (${groups.length})`}
      </summary>
      <p className="detail">
        Shoppers see a group as one value. For example, the group “Blue” has the values “Navy” and
        “Sky”.
      </p>
      {error && <p role="alert">{error}</p>}
      {groups.length === 0 && !canEdit && <p>This filter has no groups.</p>}
      {groups.map((group) => (
        <GroupFields
          key={group.value}
          {...{ group, canEdit, proposed }}
          onChange={(edit) => onChange((groups) => changeGroup(groups, group.value, edit))}
          onRename={(to) => rename(group.value, to)}
          onRemove={async (button) => {
            const isRemoved = await onChange((groups) =>
              groups.filter(({ value }) => value !== group.value),
            );
            if (isRemoved) focusAfter(button, all.current?.querySelector("summary"));
          }}
        />
      ))}
      {canEdit && (
        <EntryForm
          name={`Add a group to ${label}`}
          action="Add group"
          actionLabel={`Add group to ${label}`}
          onAdd={async (read) => {
            const value = read("name").trim();
            const values = [toValue(read("value"), proposed)];
            return isFree(value) && onChange((groups) => [...groups, { value, values }]);
          }}
        >
          <NameField />
          <ValueField proposed={proposed} />
        </EntryForm>
      )}
    </details>
  );
}

interface FiltersProps {
  callServer: CallServer;
  canEdit: boolean;
  /** Tells about work that failed after the person opened a different view. */
  onLost: (message: string) => void;
  /** Changes when an import ends. It is absent when the page cannot know this. */
  imports: number | undefined;
}

/** Here a person selects the filters that shoppers get, their order and their groups. */
export function Filters({ callServer, canEdit, onLost, imports }: FiltersProps) {
  const { draft, change, setError, ...bar } = useDraft(callServer, onLost);
  const { time } = useOrder(callServer, undefined, bar.isPublished);
  const heading = useRef<HTMLHeadingElement>(null);
  const { data: available, error: errorOfNames } = useAnswer<{
    filters: { name: string }[];
    partial?: true;
  }>(callServer, "/v1/filters/available", imports);
  const filters = draft?.filters ?? [];
  const names = available?.filters.map(({ name }) => name);
  const unused = names?.filter((name) => !filters.some((filter) => filter.name === name)) ?? [];

  const { data: store } = useAnswer<StoreFacts>(callServer, "/v1/store", imports);
  const market = store?.markets[0];
  const place = store && market ? { locale: store.locale, market: market.id } : undefined;
  const { data: preview, error: errorOfPreview } = useAnswer<Preview>(
    callServer,
    filters.length > 0 ? previewPath(place, "store") : undefined,
    draft?.version,
  );
  const valuesOf = (name: string) => {
    // After an error, the preview can be from before the last change.
    if (errorOfPreview || !market) return [];
    const counted = preview?.filters?.find(({ filter }) => filter === `filter.${name}`);
    // During an import, the market can have a new currency, and the prices still the old one.
    const price = preview?.products.find(({ price }) => price)?.price;
    return counted ? describeValues(counted, price?.currency ?? market.currency) : [];
  };

  if (!draft) return bar.error ? <p role="alert">{bar.error}</p> : <p>Reading the filters…</p>;

  /** Changes only the filters, and keeps all other parts of the draft. */
  const changeFilters: Change<StoreFilter[]> = (edit) =>
    change((draft) => ({ filters: edit(draft.filters ?? []) }));
  async function add(name: string) {
    if (filters.length >= MAX_FILTERS) {
      setError(`A store can have ${MAX_FILTERS} filters at most.`);
      return false;
    }
    const isAdded = await changeFilters((all) =>
      all.some((filter) => filter.name === name) ? all : [...all, { name }],
    );
    // The form goes away with the last filter, and the focus with it.
    const hasForm = heading.current?.parentElement?.querySelector(":scope > form");
    if (isAdded && !hasForm && document.activeElement === document.body) {
      heading.current?.focus({ preventScroll: true });
    }
    return isAdded;
  }
  async function remove(name: string, button: HTMLButtonElement) {
    const isRemoved = await changeFilters((all) => all.filter((one) => one.name !== name));
    if (isRemoved) focusAfter(button, heading.current);
  }
  const failure = errorOfNames ?? errorOfPreview;

  return (
    <>
      <DraftBar {...{ canEdit, time, ...bar }} />
      <section aria-labelledby="filters">
        <h2 id="filters" ref={heading} tabIndex={-1}>
          Filters
        </h2>
        <p className="detail">
          Shoppers make a list shorter with these filters. They get them in this order. Below each
          filter, you see the values that shoppers get after the publication.
        </p>
        {filters.length === 0 && <p>Your store has no filters.</p>}
        <ul aria-labelledby="filters" className="filters">
          {filters.map((filter, index) => {
            const { name } = filter;
            const label = labelOf(name);
            const values = valuesOf(name);
            return (
              <li key={name}>
                <div className="bar">
                  <h3>{label}</h3>
                  {names && !available?.partial && !names.includes(name) && (
                    <span className="detail">No product has this now.</span>
                  )}
                  {canEdit && (
                    <div className="buttons">
                      <button
                        type="button"
                        aria-label={`Move ${label} earlier`}
                        aria-disabled={index === 0}
                        {...decideWith(() => {
                          if (index > 0) void changeFilters((all) => moveFilter(all, name, -1));
                        })}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${label} later`}
                        aria-disabled={index === filters.length - 1}
                        {...decideWith(() => {
                          if (index < filters.length - 1)
                            void changeFilters((all) => moveFilter(all, name, 1));
                        })}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${label}`}
                        {...decideWith((button) => void remove(name, button))}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>
                {values.length > 0 && (
                  <ul className="values" aria-label={`Preview of ${label}`}>
                    {values.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                )}
                {canGroup(name) && (
                  <Groups
                    {...{ callServer, place, filter, canEdit, setError }}
                    onChange={(edit) => changeFilters((all) => changeGroups(all, name, edit))}
                  />
                )}
              </li>
            );
          })}
        </ul>
        {canEdit && available?.partial && (
          <p className="note">
            Your products have more options than this page can show. Use the API to add the others.
          </p>
        )}
        {failure && <p role="alert">{failure}</p>}
        {canEdit && unused.length > 0 && (
          <EntryForm
            name="New filter"
            actionLabel="Add the filter"
            onAdd={(read) => add(read("filter"))}
          >
            <label>
              Add a filter{" "}
              <select name="filter">
                {KINDS.map((kind) => (
                  <optgroup key={kind} label={kind}>
                    {unused
                      .filter((name) => kindOf(name) === kind)
                      .map((name) => (
                        <option key={name} value={name}>
                          {labelOf(name)}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </label>
          </EntryForm>
        )}
      </section>
    </>
  );
}
