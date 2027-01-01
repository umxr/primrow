// The filters of the list. The merchant selects them in Primrow, and Liquid gives the texts.

/** @typedef {NonNullable<import("./primrow-api.js").SearchResults["filters"]>[number]} Filter */

const PREFIX = "filter.";
/** The server refuses a request with more. */
const MAX_FILTERS = 10;
const MAX_VALUES = 50;

/**
 * The fields with a number that is not in the address yet. It stays when an answer arrives.
 *
 * @type {Set<EventTarget | null>}
 */
const written = new Set();

/** @param {Event} event */
export function keepText({ target }) {
  if (isNumber(target)) written.add(target);
}
export function forgetText() {
  written.clear();
}

/** @param {EventTarget | null} target @returns {target is HTMLInputElement} */
export function isNumber(target) {
  return target instanceof HTMLInputElement && target.type === "number";
}

/** @param {URLSearchParams} searchParams */
function readFilters(searchParams) {
  const selected = [...searchParams].filter(([name, value]) => value && name.startsWith(PREFIX));
  // The two numbers of a range are one filter.
  const names = new Set(selected.map(([name]) => name.replace(/\.(min|max)$/, "")));
  return { selected, names };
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
  if (hadFocus && !parent.contains(document.activeElement)) moveFocus(parent);
  return children;
}

/** The next key of the shopper must operate near the element that goes away. @param {HTMLElement} to */
function moveFocus(to) {
  to.tabIndex = -1;
  to.focus();
}

/** @param {object} properties */
function makeField(properties) {
  const label = document.createElement("label");
  const input = Object.assign(document.createElement("input"), properties);
  const text = document.createElement("span");
  // The name of a number is above its field.
  label.append(...(isNumber(input) ? [text, input] : [input, text]));
  return label;
}

/**
 * A field for a number cannot show a currency, so its name tells it.
 *
 * @param {Intl.NumberFormat} money
 * @param {number | undefined} amount
 */
function splitMoney(money, amount) {
  const parts = money.formatToParts(amount ?? 0);
  /** @param {string[]} types */
  const join = (...types) =>
    parts.flatMap(({ type, value }) => (types.includes(type) ? [value] : [])).join("");
  return {
    currency: ` (${join("currency")})`,
    // A field accepts no space or comma between the thousands.
    number: amount === undefined ? "" : join("integer", "decimal", "fraction"),
  };
}

/**
 * Shows the filters and their selected values.
 *
 * @param {HTMLElement} element The part "filters", with the texts in its attributes.
 * @param {Filter[]} all
 * @param {URL} address
 * @param {Intl.NumberFormat} [money] It is absent when no product told its currency.
 */
export function renderFilters(element, all, { searchParams }, money) {
  const form = element.querySelector("form");
  if (!form) return;
  const texts = element.dataset;
  const { selected, names } = readFilters(searchParams);

  const groups = keepChildren(
    form,
    all.map(({ filter }) => filter),
    () => {
      const group = document.createElement("fieldset");
      group.append(document.createElement("legend"));
      return group;
    },
  );
  for (const [at, { filter: name, label, values, min, max }] of all.entries()) {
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
        if (!written.has(input)) input.value = address;
        const [end, limit] = index === 0 ? [texts.min, min] : [texts.max, max];
        const { currency, number } =
          money && name === "filter.price"
            ? splitMoney(money, limit)
            : { currency: "", number: String(limit ?? "") };
        input.placeholder = number;
        input.disabled = !address && !canAdd;
        text.textContent = `${end ?? ""}${currency}`;
      }
    }
    // No product of this list has a value. The filter keeps its place for the next list. A price has
    // no values, but the shopper can change it.
    const isEmpty = values?.length === 0;
    if (isEmpty && group.contains(document.activeElement)) moveFocus(form);
    group.hidden = isEmpty;
  }

  const count = element.querySelector("[data-part=selected]");
  if (count) count.textContent = selected.length > 0 ? `(${selected.length})` : "";
  const clear = element.querySelector("a");
  if (clear) {
    clear.hidden = selected.length === 0;
    clear.href = location.pathname + withoutFilters(searchParams);
  }
  // A link can have a filter that the store does not show.
  element.hidden = groups.every(({ hidden }) => hidden) && selected.length === 0;
}

/** @param {URLSearchParams} old */
function withoutFilters(old) {
  const kept = [...old].filter(([name]) => name !== "page" && !name.startsWith(PREFIX));
  return kept.length > 0 ? `?${new URLSearchParams(kept)}` : "";
}

/**
 * Writes the change of the shopper into an address, which then starts at the first page. The other
 * fields can be old, because the last answer is possibly on its way. Gives false when the address must
 * stay the same.
 *
 * @param {HTMLInputElement} input
 * @param {URL} address
 * @param {boolean} isReady The shopper completed the two numbers of a range.
 */
export function applyFilter(input, { searchParams }, isReady) {
  const { name, value, checked } = input;
  if (isNumber(input)) {
    if (!applyRange(input, searchParams, isReady)) return false;
  } else {
    const others = searchParams.getAll(name).filter((one) => one && one !== value);
    searchParams.delete(name);
    for (const one of checked ? [...others, value] : others) searchParams.append(name, one);
  }
  searchParams.delete("page");
  // A second click can come before the answer to the first one.
  const { selected, names } = readFilters(searchParams);
  return selected.length <= MAX_VALUES && names.size <= MAX_FILTERS;
}

/** @param {HTMLInputElement} input @param {URLSearchParams} searchParams @param {boolean} isReady */
function applyRange(input, searchParams, isReady) {
  const fields = [
    .../** @type {NodeListOf<HTMLInputElement>} */ (
      input.closest("fieldset")?.querySelectorAll("input") ?? []
    ),
  ];
  // The message moves the focus, so it is only for the field that the shopper uses.
  if (!isReady && !input.reportValidity()) return false;
  const changed = fields.filter((field) => written.has(field) && field.checkValidity());
  const old = fields.map((field) => searchParams.get(field.name) ?? "");
  let numbers = fields.map((field, at) =>
    changed.includes(field) ? field.value && toDigits(Number(field.value)) : old[at],
  );
  const [min, max] = numbers;
  if (min && max && Number(min) > Number(max)) {
    // The shopper possibly moves the range, and writes the other number now.
    if (!isReady) return false;
    numbers = [max, min];
  }
  for (const field of changed) written.delete(field);
  for (const [at, { name }] of fields.entries()) {
    const number = numbers[at];
    if (number) searchParams.set(name, number);
    else searchParams.delete(name);
  }
  return numbers.some((number, at) => number !== old[at]);
}

/** The server accepts no number such as "1e2". @param {number} number */
function toDigits(number) {
  // Without the sum, -0 gives "-0".
  return (number + 0).toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 20 });
}
