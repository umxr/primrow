import {
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useAnswer } from "./answer.ts";
import { isDecision } from "./decision.ts";
import {
  canGroup,
  changeGroups,
  type Group,
  kindOf,
  labelOf,
  newGroup,
  type StoreFilter,
  type useFilters,
} from "./filters.ts";
import type { Preview, StoreFacts } from "./list.ts";
import type { CallServer } from "./server.ts";
import { StickyBar } from "./sticky-bar.tsx";
import { askBeforeClose } from "./unsaved.ts";

/** The limit of the server. */
const MAX_FILTERS = 25;
const KINDS = ["All products", "Options", "Metafields"];

type FindNext = () => HTMLElement | null | undefined;
/** An element with the focus can go away after a change. The next Tab key must not start at the top. */
function useNextFocus() {
  const next = useRef<FindNext>(undefined);
  useLayoutEffect(() => {
    next.current?.()?.focus();
    next.current = undefined;
  });
  return (find: FindNext) => {
    next.current = find;
  };
}

/**
 * After the first click of a double click, something goes away and a different button can come below
 * the mouse. That button must ignore the second click.
 */
const decideWith = (act: () => void) => ({
  onClick: (event: MouseEvent) => {
    if (isDecision(event)) act();
  },
});

interface AddFormProps {
  onAdd: (read: (field: string) => string) => void;
  children: ReactNode;
}
function AddForm({ onAdd, children }: AddFormProps) {
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    onAdd((field) => String(data.get(field)));
    form.reset();
    // Not when "Save" adds the texts.
    if (form.contains(document.activeElement)) form.querySelector("input")?.focus();
  }
  return (
    <form onSubmit={add}>
      {children}
      <button type="submit">Add</button>
    </form>
  );
}

interface ChipsProps {
  /** The key and the text of each entry. */
  all: [key: string, text: string][];
  group: string;
  onRemove: ((key: string) => void) | undefined;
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
              {...decideWith(() => onRemove(key))}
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

interface GroupFieldsProps {
  group: Group;
  canEdit: boolean;
  /** The values of the products that are in no group. */
  proposed: string[];
  onChange: (edit: (group: Group) => Group) => void;
  onRemove: () => void;
}
function GroupFields({ group, canEdit, proposed, onChange, onRemove }: GroupFieldsProps) {
  const id = useId();
  const fields = useRef<HTMLFieldSetElement>(null);
  const focusNext = useNextFocus();
  const { value, labels = {}, values } = group;
  const title = value.trim() || "New group";

  const changeLabels = (edit: (labels: Record<string, string>) => Record<string, string>) =>
    onChange(({ labels = {}, ...rest }) => {
      const next = edit(labels);
      return Object.keys(next).length > 0 ? { ...rest, labels: next } : rest;
    });
  const chips: ChipsProps = {
    all: values.map((one) => [one, one]),
    group: title,
    onRemove: (one) => {
      focusNext(() => fields.current?.querySelector<HTMLElement>("[name=value]"));
      onChange((group) => ({ ...group, values: group.values.filter((other) => other !== one) }));
    },
  };
  const languages: ChipsProps = {
    all: Object.entries(labels).map(([locale, text]) => [locale, `${locale}: ${text}`]),
    group: title,
    onRemove: (locale) => {
      focusNext(() => fields.current?.querySelector<HTMLElement>("[name=locale]"));
      changeLabels(({ [locale]: _, ...others }) => others);
    },
  };
  if (!canEdit) {
    return (
      <fieldset>
        <legend>{title}</legend>
        <Chips {...chips} onRemove={undefined} />
        <Chips {...languages} onRemove={undefined} />
      </fieldset>
    );
  }

  return (
    <fieldset ref={fields}>
      <legend>{title}</legend>
      <div className="bar">
        <label>
          Name{" "}
          <input
            name="name"
            autoComplete="off"
            maxLength={255}
            value={value}
            onChange={({ target: { value } }) => onChange((group) => ({ ...group, value }))}
          />
        </label>
        <button
          type="button"
          aria-label={value.trim() ? `Remove the group ${title}` : "Remove the new group"}
          {...decideWith(onRemove)}
        >
          Remove group
        </button>
      </div>
      <Chips {...chips} />
      <AddForm
        onAdd={(read) => {
          const text = read("value");
          // A value of a product can have spaces around it.
          const value = proposed.includes(text) ? text : text.trim();
          onChange((group) => ({ ...group, values: [...new Set([...group.values, value])] }));
        }}
      >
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
      </AddForm>
      <Chips {...languages} />
      <AddForm
        onAdd={(read) => {
          const [locale = ""] = Intl.getCanonicalLocales(read("locale").trim());
          changeLabels((labels) => ({ ...labels, [locale]: read("text").trim() }));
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
      </AddForm>
    </fieldset>
  );
}

interface GroupsProps {
  callServer: CallServer;
  filter: StoreFilter;
  canEdit: boolean;
  onChange: (edit: (groups: Group[]) => Group[]) => void;
}
function Groups({ callServer, filter: { name, groups = [] }, canEdit, onChange }: GroupsProps) {
  const [isOpen, setIsOpen] = useState(false);
  const all = useRef<HTMLDetailsElement>(null);
  const focusNext = useNextFocus();
  const label = labelOf(name);

  const { data: store } = useAnswer<StoreFacts>(
    callServer,
    isOpen && canEdit ? "/v1/store" : undefined,
  );
  const market = store?.markets[0]?.id;
  const query = store && market && { locale: store.locale, market, limit: "1", count: name };
  const { data, error } = useAnswer<Preview>(
    callServer,
    query ? `/v1/preview/search?${new URLSearchParams(query)}` : undefined,
  );
  // A product with the name of the group as its value is also in the group.
  const used = new Set(groups.flatMap(({ value, values }) => [value, ...values]));
  const proposed = (data?.filters?.[0]?.values ?? [])
    .map(({ value }) => value)
    .filter((value) => !used.has(value));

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
      {groups.map((group, place) => (
        <GroupFields
          key={group.key}
          {...{ group, canEdit, proposed }}
          onChange={(edit) =>
            onChange((groups) => groups.map((one, index) => (index === place ? edit(one) : one)))
          }
          onRemove={() => {
            focusNext(() => all.current?.querySelector("summary"));
            onChange((groups) => groups.toSpliced(place, 1));
          }}
        />
      ))}
      {canEdit && (
        <button
          type="button"
          aria-label={`Add a group to ${label}`}
          onClick={() => {
            focusNext(() =>
              [...(all.current?.querySelectorAll<HTMLElement>("[name=name]") ?? [])].at(-1),
            );
            onChange((groups) => [...groups, newGroup()]);
          }}
        >
          Add a group
        </button>
      )}
    </details>
  );
}

interface FiltersProps extends ReturnType<typeof useFilters> {
  callServer: CallServer;
  canEdit: boolean;
}

/** Here a person selects the filters that shoppers get, their order and their groups. */
export function Filters(props: FiltersProps) {
  const { callServer, canEdit, filters, hasChanges, isSaved, isSaving, isUnsure } = props;
  const { saveError, readError, setSaveError, load, change, save, discard } = props;
  const error = saveError ?? readError;
  const all = useRef<HTMLUListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusNext = useNextFocus();
  useEffect(() => {
    void load();
  }, [load]);
  const { data: available, error: errorOfNames } = useAnswer<{
    filters: { name: string }[];
    partial?: true;
  }>(callServer, "/v1/filters/available");
  const names = available?.filters.map(({ name }) => name);
  const unused = names?.filter((name) => !filters?.some((filter) => filter.name === name)) ?? [];

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("filter") ?? "");
    if (!name || !filters) return;
    if (filters.length >= MAX_FILTERS) {
      setSaveError(`A store can have ${MAX_FILTERS} filters at most.`);
      return;
    }
    change((all) => [...all.filter((filter) => filter.name !== name), { name }]);
  }
  function move(name: string, step: -1 | 1) {
    change((all) => {
      const from = all.findIndex((filter) => filter.name === name);
      const [one, other] = [all[from], all[from + step]];
      return one && other ? all.with(from, other).with(from + step, one) : all;
    });
  }

  /** A text that the person wrote, but did not add, is also a change. */
  const formsWithText = () =>
    [...(all.current?.querySelectorAll("form") ?? [])].filter((form) =>
      [...form.querySelectorAll("input")].some(({ value }) => value !== ""),
    );
  const [hasText, setHasText] = useState(false);
  const lookForText = () => setHasText(formsWithText().length > 0);
  // Each action can empty a form or remove it.
  useEffect(lookForText);
  useEffect(() => (hasText ? askBeforeClose(false) : undefined), [hasText]);
  const canSave = (hasChanges || hasText) && !isSaving;
  // "Discard" also reads the filters again, after a read that failed.
  const canDiscard = canSave || (isUnsure && !isSaving);

  function saveAll() {
    if (!canSave) return;
    for (const form of formsWithText()) {
      // The browser shows its message only in an open part of the page.
      const part = form.closest("details");
      if (part) part.open = true;
      if (!form.reportValidity()) return;
      form.requestSubmit();
    }
    void save();
  }
  function discardAll() {
    if (!canDiscard) return;
    for (const form of formsWithText()) form.reset();
    lookForText();
    discard();
  }

  return (
    <section aria-labelledby="filters">
      <h2 id="filters" ref={heading} tabIndex={-1}>
        Filters
      </h2>
      <p className="detail">
        Shoppers make a list shorter with these filters. They get them in this order.
      </p>
      <StickyBar>
        {error && <p role="alert">{error}</p>}
        <p role="status" className={hasChanges || hasText ? "note" : ""}>
          {isSaving
            ? "Saving your changes…"
            : hasChanges || hasText
              ? "Your changes are not saved. Shoppers get them after you select “Save”."
              : isUnsure
                ? !readError && "Reading the newest filters…"
                : isSaved && "Saved. Shoppers get a change after 10 seconds at most."}
        </p>
        {canEdit && (
          // With "disabled", a button would lose the focus after the person used it.
          <div className="buttons">
            <button type="button" aria-disabled={!canDiscard} {...decideWith(discardAll)}>
              Discard
            </button>
            <button
              type="button"
              className="main"
              aria-disabled={!canSave}
              {...decideWith(saveAll)}
            >
              Save
            </button>
          </div>
        )}
      </StickyBar>
      {!filters && !error && <p>Reading the filters…</p>}
      {filters?.length === 0 && <p>Your store has no filters.</p>}
      <ul aria-labelledby="filters" className="filters" ref={all} onInput={lookForText}>
        {filters?.map((filter, place) => {
          const { name } = filter;
          const label = labelOf(name);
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
                      aria-disabled={place === 0}
                      // The second click of a pair would move the filter that is then below the mouse.
                      onClick={(event) => place > 0 && isDecision(event) && move(name, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${label} later`}
                      aria-disabled={place === filters.length - 1}
                      onClick={(event) =>
                        place < filters.length - 1 && isDecision(event) && move(name, 1)
                      }
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${label}`}
                      {...decideWith(() => {
                        focusNext(() => heading.current);
                        change((all) => all.filter((one) => one.name !== name));
                      })}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
              {canGroup(name) && (
                <Groups
                  {...{ callServer, filter, canEdit }}
                  onChange={(edit) => change((all) => changeGroups(all, name, edit))}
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
      {errorOfNames && <p role="alert">{errorOfNames}</p>}
      {canEdit && filters && unused.length > 0 && (
        <form onSubmit={add}>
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
          <button type="submit">Add</button>
        </form>
      )}
    </section>
  );
}
