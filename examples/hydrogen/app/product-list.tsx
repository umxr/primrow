import type { FilterValues, Product } from "@primrow/sdk";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Form, Link, useLocation, useSubmit } from "react-router";
import { describeCurrency, formatPrice } from "./market.ts";
import { PAGE_SIZE, type ShopResults } from "./primrow.ts";

/** Primrow gives the first 10,000 products of a list, and no page after them. */
const MAX_PAGES = Math.floor(10_000 / PAGE_SIZE);
/** Primrow gives the name of an option. The storefront gives the other names. */
const LABELS: Record<string, string> = {
  "filter.vendor": "Brand",
  "filter.type": "Type",
  "filter.tag": "Tag",
  "filter.available": "Availability",
  "filter.price": "Price",
};

interface Props {
  results: ShopResults;
  /** The text for the shopper of each order. The name "" is the usual one. */
  orders: Record<string, string>;
  /** The text of a search. */
  q?: string;
}

export function ProductList({ results, orders, q }: Props) {
  const { products, total, filters = [], isFromShopify } = results;
  const { pathname } = useLocation();
  return (
    <>
      {isFromShopify ? (
        <p>The filters and the order do not operate now. These are the first products:</p>
      ) : (
        <Filters key={pathname} {...{ filters, products, orders, q }} />
      )}
      <p role="status">
        {total === 0 ? "No products found" : total === 1 ? "1 product" : `${total} products`}
      </p>
      <ul aria-label="Products" className="products">
        {products.map((product) => (
          <Tile key={product.id} product={product} />
        ))}
      </ul>
      <Pages results={results} />
    </>
  );
}

/** Primrow refuses a negative price, "1e2", and a lowest number above the highest one. */
function hasCorrectNumbers(form: HTMLFormElement) {
  for (const field of form.querySelectorAll<HTMLInputElement>("[type=number]")) {
    if (field.value) field.value = String(field.valueAsNumber);
    const lowest = form.elements.namedItem(field.name.replace(/max$/, "min"));
    if (lowest !== field && lowest instanceof HTMLInputElement)
      field.min = lowest.value || lowest.min;
  }
  // The browser shows the fault next to the field.
  return form.reportValidity();
}

/**
 * The address contains the selected filters, so that the shopper can share it and go back. The fields
 * keep each click immediately, also while the results of the last one are on their way.
 */
export function Filters({
  filters,
  products,
  orders,
  q,
}: Omit<Props, "results"> & { filters: FilterValues[]; products: Product[] }) {
  const submit = useSubmit();
  const form = useRef<HTMLFormElement>(null);
  const location = useLocation();
  const address = new URLSearchParams(location.search);
  /** A list without products tells no currency, but the last one stays correct. */
  const [currency, setCurrency] = useState<string>();
  const newest = products.find(({ price }) => price)?.price?.currency;
  if (newest && newest !== currency) setCurrency(newest);
  /** The address that agrees with the fields. */
  const shown = useRef(address.toString());

  /** The address gets only the fields with a value. A new filter starts again at the first page. */
  function apply() {
    if (!form.current || !hasCorrectNumbers(form.current)) return;
    const fields = [...new FormData(form.current)].filter(([, value]) => value);
    const address = new URLSearchParams(fields as [string, string][]);
    shown.current = address.toString();
    submit(address, { action: location.pathname, preventScrollReset: true });
  }

  // The address can also change without the form, for example when the shopper goes back. After a
  // change by the form, the fields can already have a newer text, which must stay.
  // `useEffect` is too late: the browser then shows the new products with the old filters for a moment.
  useLayoutEffect(() => {
    const address = new URLSearchParams(location.search);
    if (address.toString() === shown.current) return;
    shown.current = address.toString();
    for (const field of form.current?.querySelectorAll<HTMLInputElement>("[name]") ?? []) {
      if (field.type === "checkbox") {
        field.checked = address.getAll(field.name).includes(field.value);
      } else {
        field.value = address.get(field.name) ?? "";
      }
    }
  }, [location]);

  // Only one time: the shopper can use the fields before the scripts of the page operate.
  useEffect(() => {
    const fields = form.current?.querySelectorAll<HTMLInputElement>("[name]") ?? [];
    const isChanged = [...fields].some(({ type, name, value, checked, defaultChecked }) =>
      type === "checkbox" ? checked !== defaultChecked : value !== (address.get(name) ?? ""),
    );
    if (isChanged) apply();
  }, []);

  return (
    <Form
      ref={form}
      className="filters"
      autoComplete="off"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
    >
      {q && <input type="hidden" name="q" defaultValue={q} />}
      <label>
        Sort{" "}
        <select name="sort" defaultValue={address.get("sort") ?? ""} onChange={apply}>
          {Object.entries(orders).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {filters.map(({ filter: name, label, values, min, max }) => {
        // No product of this list has a value.
        if (values?.length === 0) return null;
        const title = label ?? LABELS[name] ?? name.replace(/^.*\./, "");
        const number = (text: string, end: "min" | "max", limit = 0) => {
          const price = name === "filter.price" && currency && describeCurrency(currency);
          // The field reads a text in the language of the browser. Chrome and Safari accept a point in
          // each language.
          const hint = price ? limit.toFixed(price.decimals) : String(limit);
          return (
            <label>
              {text} {title.toLowerCase()} {price && `(${price.symbol}) `}
              <input
                type="number"
                name={`${name}.${end}`}
                // Other numbers can be negative, for example the power of a lens.
                min={name === "filter.price" ? "0" : undefined}
                step="any"
                defaultValue={address.get(`${name}.${end}`) ?? ""}
                placeholder={limit ? hint : undefined}
              />
            </label>
          );
        };
        return (
          <fieldset key={name}>
            <legend>{title}</legend>
            {values?.map(({ value, label, count }) => (
              <label key={value}>
                <input
                  type="checkbox"
                  name={name}
                  value={value}
                  defaultChecked={address.getAll(name).includes(value)}
                  onChange={apply}
                />
                {name === "filter.available" ? "In stock" : label} ({count})
              </label>
            ))}
            {!values && number("Lowest", "min", min)}
            {!values && number("Highest", "max", max)}
          </fieldset>
        );
      })}
      <button type="submit">Apply</button>
    </Form>
  );
}

interface TileProps {
  product: Product;
  /** More content below the product. */
  children?: ReactNode;
}
export function Tile({ product: { handle, title, image, price, available }, children }: TileProps) {
  return (
    <li>
      {image && <img src={image.url} alt={image.alt ?? ""} loading="lazy" />}
      <h2>
        <Link to={`/products/${handle}`}>{title}</Link>
      </h2>
      {price && (
        <p>
          {price.min !== price.max && "From "}
          {formatPrice(price.min, price.currency)}
        </p>
      )}
      {!available && <p>Sold out</p>}
      {children}
    </li>
  );
}

export function Pages({ results: { page, total } }: Pick<Props, "results">) {
  const { search } = useLocation();
  const toPage = (page: number) => {
    const address = new URLSearchParams(search);
    address.set("page", String(page));
    return `?${address}`;
  };
  const pages = Math.min(Math.ceil(total / PAGE_SIZE), MAX_PAGES);
  return (
    <nav aria-label="Pages">
      {page > 1 && <Link to={toPage(page - 1)}>Previous page</Link>}{" "}
      {page < pages && <Link to={toPage(page + 1)}>Next page</Link>}
    </nav>
  );
}
