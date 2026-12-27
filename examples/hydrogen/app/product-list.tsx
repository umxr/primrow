import type { FilterValues, Product } from "@primrow/sdk";
import { useEffect, useRef } from "react";
import { Form, Link, useLocation, useSubmit } from "react-router";
import { formatPrice } from "./market.ts";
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
  return (
    <>
      {isFromShopify ? (
        <p>The filters and the order do not operate now. These are the first products:</p>
      ) : (
        <Filters filters={filters} orders={orders} q={q} />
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

/**
 * The address contains the selected filters, so that the shopper can share it and go back. The fields
 * keep each click immediately, also while the results of the last one are on their way.
 */
function Filters({ filters, orders, q }: Omit<Props, "results"> & { filters: FilterValues[] }) {
  const submit = useSubmit();
  const form = useRef<HTMLFormElement>(null);
  const { pathname, search } = useLocation();
  const address = new URLSearchParams(search);
  /** The address that agrees with the fields. */
  const shown = useRef(address.toString());

  /** The address gets only the fields with a value. A new filter starts again at the first page. */
  function apply() {
    const fields = [...new FormData(form.current ?? undefined)].filter(([, value]) => value);
    const address = new URLSearchParams(fields as [string, string][]);
    shown.current = address.toString();
    submit(address, { action: pathname, preventScrollReset: true });
  }

  // The address can also change without the form, for example when the shopper goes back. After a
  // change by the form, the fields can already have a newer text, which must stay.
  useEffect(() => {
    const address = new URLSearchParams(search);
    if (address.toString() === shown.current) return;
    shown.current = address.toString();
    for (const field of form.current?.querySelectorAll<HTMLInputElement>("[name]") ?? []) {
      if (field.type === "checkbox") {
        field.checked = address.getAll(field.name).includes(field.value);
      } else {
        field.value = address.get(field.name) ?? "";
      }
    }
  }, [search]);

  return (
    <Form
      ref={form}
      className="filters"
      autoComplete="off"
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
        const title = label ?? LABELS[name] ?? name.replace(/^.*\./, "");
        const number = (text: string, end: "min" | "max", limit = 0) => (
          <label>
            {text} {title.toLowerCase()}{" "}
            <input
              type="number"
              name={`${name}.${end}`}
              min="0"
              step="any"
              defaultValue={address.get(`${name}.${end}`) ?? ""}
              placeholder={limit ? String(limit) : undefined}
            />
          </label>
        );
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

function Tile({ product: { handle, title, image, price, available } }: { product: Product }) {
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
    </li>
  );
}

function Pages({ results: { page, total } }: Pick<Props, "results">) {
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
