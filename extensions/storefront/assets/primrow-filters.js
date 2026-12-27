// The filters of the list. The merchant selects them in Primrow, and Liquid gives the texts.

/** @typedef {NonNullable<import("./primrow-api.js").SearchResults["filters"]>[number]} Filter */

const PREFIX = "filter.";

/**
 * @template {keyof HTMLElementTagNameMap} Tag
 * @param {Tag} tag
 * @param {object} properties
 * @param {(Node | string)[]} children
 */
function make(tag, properties, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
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

  /** @param {Filter} filter */
  const toFields = ({ filter: name, values, min, max }) => {
    if (values) {
      const selected = searchParams.getAll(name);
      return values.map(({ value, label, count }) => {
        const checked = selected.includes(value);
        const text = name === "filter.available" ? texts.inStock : label;
        const box = make("input", { type: "checkbox", name, value, checked });
        return make("label", {}, box, ` ${text} (${count})`);
      });
    }
    return /** @type {const} */ ([
      ["min", min],
      ["max", max],
    ]).map(([end, limit]) => {
      const input = make("input", {
        type: "number",
        step: "any",
        name: `${name}.${end}`,
        value: searchParams.get(`${name}.${end}`) ?? "",
        placeholder: String(limit ?? ""),
      });
      // Other numbers can be negative, for example the power of a lens.
      if (name === "filter.price") input.min = "0";
      return make("label", {}, `${texts[end]} `, input);
    });
  };
  const groups = filters.map((filter) => {
    const name = filter.filter.slice(PREFIX.length);
    const title = filter.label ?? texts[name] ?? name.replace(/^.*\./, "");
    return make("fieldset", {}, make("legend", { textContent: title }), ...toFields(filter));
  });

  const old = document.activeElement;
  form.replaceChildren(...groups);
  // The shopper continues at the same field, and a number that is not complete stays.
  if (old instanceof HTMLInputElement) {
    const isBox = old.type === "checkbox";
    const field = [...form.querySelectorAll("input")].find(
      ({ name, value }) => name === old.name && (!isBox || value === old.value),
    );
    if (field && !isBox) field.value = old.value;
    field?.focus({ preventScroll: true });
  }

  const count = [...searchParams].filter(
    ([name, value]) => value && name.startsWith(PREFIX),
  ).length;
  const selected = element.querySelector("[data-part=selected]");
  if (selected) selected.textContent = count > 0 ? `(${count})` : "";
  const clear = element.querySelector("a");
  if (clear) {
    clear.hidden = count === 0;
    clear.href = location.pathname + withoutFilters(searchParams);
  }
  element.hidden = filters.length === 0;
}

/** @param {URLSearchParams} old */
function withoutFilters(old) {
  const kept = [...old].filter(([name]) => name !== "page" && !name.startsWith(PREFIX));
  return kept.length > 0 ? `?${new URLSearchParams(kept)}` : "";
}

/**
 * Writes the fields into an address, which then starts at the first page. A filter without a field
 * stays, because a link can have it.
 *
 * @param {HTMLFormElement} form
 * @param {URL} address
 */
export function applyFilters(form, { searchParams }) {
  searchParams.delete("page");
  for (const { name } of form.querySelectorAll("input")) searchParams.delete(name);
  const fields = new FormData(form);
  for (const [name, value] of fields) {
    if (!name.endsWith(".max")) continue;
    const lowest = name.replace(/max$/, "min");
    const other = fields.get(lowest);
    if (!value || !other || Number(other) <= Number(value)) continue;
    fields.set(lowest, value);
    fields.set(name, other);
  }
  for (const [name, value] of fields) if (value) searchParams.append(name, String(value));
}
