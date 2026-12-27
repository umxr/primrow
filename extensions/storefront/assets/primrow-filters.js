// The filters of the list. The merchant selects them in Primrow, and Liquid gives the texts.

/** @typedef {NonNullable<import("./primrow-api.js").SearchResults["filters"]>[number]} Filter */

const PREFIX = "filter.";
/** The server refuses a request with more. */
const MAX_FILTERS = 10;
const MAX_VALUES = 50;

/**
 * The field with a text that is not complete. It stays when an answer arrives.
 *
 * @type {EventTarget | null}
 */
let written = null;

/** @param {Event} event */
export function keepText({ target }) {
  written = target;
}
export function forgetText() {
  written = null;
}

/**
 * Gives one child for each key. A child that is there keeps its place, because an element that moves
 * loses the focus, the position of its list, and the text that the shopper writes.
 *
 * @param {HTMLElement} parent
 * @param {string[]} keys
 * @param {(key: string) => HTMLElement} create
 */
function keepChildren(parent, keys, create) {
  const old = new Map(
    [
      .../** @type {NodeListOf<HTMLElement>} */ (parent.querySelectorAll(":scope > [data-key]")),
    ].map((child) => [child.dataset.key ?? "", child]),
  );
  const hadFocus = parent.contains(document.activeElement);
  for (const [key, child] of old) if (!keys.includes(key)) child.remove();
  const children = keys.map((key) => {
    const child = old.get(key) ?? create(key);
    child.dataset.key = key;
    if (!old.has(key)) parent.append(child);
    return child;
  });
  if (hadFocus && !parent.contains(document.activeElement)) {
    parent.tabIndex = -1;
    parent.focus();
  }
  return children;
}

/** @param {object} properties */
function makeField(properties) {
  const label = document.createElement("label");
  const input = Object.assign(document.createElement("input"), properties);
  label.append(input, document.createElement("span"));
  return label;
}

/**
 * Shows the filters and their selected values.
 *
 * @param {HTMLElement} element The part "filters", with the texts in its attributes.
 * @param {Filter[]} filters
 * @param {URL} address
 */
export function renderFilters(element, filters, { searchParams }) {
  const form = element.querySelector("form");
  if (!form) return;
  const texts = element.dataset;
  const selected = [...searchParams].filter(([name, value]) => value && name.startsWith(PREFIX));
  // The two numbers of a range are one filter.
  const names = new Set(selected.map(([name]) => name.replace(/\.(min|max)$/, "")));

  const groups = keepChildren(
    form,
    filters.map(({ filter }) => filter),
    () => {
      const group = document.createElement("fieldset");
      group.append(document.createElement("legend"));
      return group;
    },
  );
  for (const [at, { filter: name, label, values, min, max }] of filters.entries()) {
    const group = groups[at];
    if (!group) continue;
    const short = name.slice(PREFIX.length);
    const legend = group.querySelector("legend");
    if (legend) legend.textContent = label ?? texts[short] ?? short.replace(/^.*\./, "");
    const canAdd = selected.length < MAX_VALUES && (names.has(name) || names.size < MAX_FILTERS);

    const fields = values
      ? keepChildren(
          group,
          values.map(({ value }) => value),
          (value) => makeField({ type: "checkbox", name, value }),
        )
      : keepChildren(group, ["min", "max"], (end) =>
          // Other numbers can be negative, for example the power of a lens.
          makeField({
            type: "number",
            step: "any",
            name: `${name}.${end}`,
            min: name === "filter.price" ? "0" : "",
          }),
        );
    for (const [index, field] of fields.entries()) {
      const input = field.querySelector("input");
      const text = field.querySelector("span");
      if (!input || !text) continue;
      const value = values?.[index];
      if (value) {
        input.checked = searchParams.getAll(name).includes(value.value);
        input.disabled = !input.checked && !canAdd;
        const shown = name === "filter.available" ? texts.inStock : value.label;
        text.textContent = `${shown} (${value.count})`;
      } else {
        const address = searchParams.get(input.name) ?? "";
        if (input !== written) input.value = address;
        input.placeholder = String((index === 0 ? min : max) ?? "");
        input.disabled = !address && !canAdd;
        text.textContent = (index === 0 ? texts.min : texts.max) ?? "";
      }
    }
  }

  const count = element.querySelector("[data-part=selected]");
  if (count) count.textContent = selected.length > 0 ? `(${selected.length})` : "";
  const clear = element.querySelector("a");
  if (clear) {
    clear.hidden = selected.length === 0;
    clear.href = location.pathname + withoutFilters(searchParams);
  }
  // A link can have a filter that the store does not show.
  element.hidden = filters.length === 0 && selected.length === 0;
}

/** @param {URLSearchParams} old */
function withoutFilters(old) {
  const kept = [...old].filter(([name]) => name !== "page" && !name.startsWith(PREFIX));
  return kept.length > 0 ? `?${new URLSearchParams(kept)}` : "";
}

/**
 * Writes one field into an address, which then starts at the first page. The other fields can be old,
 * because the last answer is possibly on its way. Gives false when the shopper must correct the field.
 *
 * @param {HTMLInputElement} input
 * @param {URL} address
 */
export function applyFilter(input, { searchParams }) {
  const { name, type, value, checked } = input;
  if (type !== "checkbox" && !input.reportValidity()) return false;
  forgetText();
  searchParams.delete("page");
  if (type === "checkbox") {
    const others = searchParams.getAll(name).filter((one) => one && one !== value);
    searchParams.delete(name);
    for (const one of checked ? [...others, value] : others) searchParams.append(name, one);
    return true;
  }
  if (value) searchParams.set(name, toDigits(Number(value)));
  else searchParams.delete(name);
  const [lowest, highest] = ["min", "max"].map((end) => name.replace(/(min|max)$/, end));
  const [min, max] = [lowest, highest].map((one) => searchParams.get(one ?? ""));
  if (lowest && highest && min && max && Number(min) > Number(max)) {
    searchParams.set(lowest, max);
    searchParams.set(highest, min);
  }
  return true;
}

/** The server accepts no number such as "1e2". @param {number} number */
function toDigits(number) {
  // Without the sum, -0 gives "-0".
  return (number + 0).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
}
