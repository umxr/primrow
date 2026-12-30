import type { Product } from "@primrow/sdk";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { Form, Link, useLocation, useNavigate } from "react-router";
import { primrow } from "./primrow.ts";

const toPage = ({ handle }: Product) => `/products/${handle}`;

/** Shows the best products while the shopper writes. Without JavaScript, it is a usual form. */
export function SearchBox() {
  const navigate = useNavigate();
  const location = useLocation();
  const q = new URLSearchParams(location.search).get("q") ?? "";
  const field = useRef<HTMLInputElement>(null);
  /** The text of the address that the field showed or sent. */
  const shown = useRef(q);
  const request = useRef<AbortController>(undefined);
  const [products, setProducts] = useState<Product[]>([]);
  /** The product that the arrow keys selected. */
  const [active, setActive] = useState(-1);

  function show(products: Product[]) {
    setProducts(products);
    setActive(-1);
  }
  function close() {
    // An answer that arrives later must not open the list again.
    request.current?.abort();
    show([]);
  }

  // The address can also change without the field, for example when the shopper goes back. After a
  // search from the field, it can already have a newer text, which must stay. A new
  // search can also stop another one, and `q` then stays the same.
  // Not `useEffect`, as in product-list.tsx.
  useLayoutEffect(() => {
    if (q === shown.current) return;
    shown.current = q;
    if (field.current) field.current.value = q;
  }, [location]);

  function send() {
    shown.current = field.current?.value ?? "";
    close();
  }

  async function suggest(text: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    if (!text.trim()) return show([]);
    // Without an answer, the shopper can still send the form.
    const answer = await primrow.autocomplete({ q: text }, { signal }).catch(() => undefined);
    if (!signal.aborted) show(answer?.products ?? []);
  }

  function select(event: KeyboardEvent) {
    const product = products[active];
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && product) {
      close();
      navigate(toPage(product));
    } else if (event.key === "ArrowDown") setActive(Math.min(active + 1, products.length - 1));
    else if (event.key === "ArrowUp") setActive(Math.max(active - 1, -1));
    else return;
    event.preventDefault();
  }

  return (
    <Form action="/search" role="search" className="search" onSubmit={send}>
      <input
        ref={field}
        type="search"
        name="q"
        aria-label="Search"
        placeholder="Search"
        defaultValue={q}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={products.length > 0}
        aria-controls="suggestions"
        aria-activedescendant={active < 0 ? undefined : `suggestion-${active}`}
        onChange={({ currentTarget: { value } }) => suggest(value)}
        onKeyDown={select}
        onBlur={close}
      />
      <button type="submit">Search</button>
      <div
        id="suggestions"
        role="listbox"
        aria-label="Products"
        hidden={products.length === 0}
        // The field keeps the focus, so that a click arrives before the list closes.
        onMouseDown={(event) => event.preventDefault()}
      >
        {products.map((product, index) => (
          <Link
            key={product.id}
            id={`suggestion-${index}`}
            to={toPage(product)}
            role="option"
            aria-selected={index === active}
            tabIndex={-1}
            onClick={close}
          >
            {product.title}
          </Link>
        ))}
      </div>
    </Form>
  );
}
