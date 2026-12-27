import { serverPrimrow } from "@primrow/example-hydrogen/app/primrow.server.ts";
import { primrow, toParameters } from "@primrow/example-hydrogen/app/primrow.ts";
import { Filters, Pages, Tile } from "@primrow/example-hydrogen/app/product-list.tsx";
import {
  type Primrow,
  PrimrowError,
  type Product,
  type SearchParameters,
  type SearchResults,
} from "@primrow/sdk";
import { type ReactNode, useState } from "react";
import { data, useLocation, useRevalidator } from "react-router";
import { type OwnRule, readRule, saveRule, useRule } from "../rules.ts";
import { ACTIONS, type Action, type RuleRequest } from "../visitor-rule.ts";
import type { Route } from "./+types/search.ts";

const TIMEOUT_MS = 5000;
const ORDERS = {
  "": "Best match",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
};
const NAMES = { pin: "Pin", boost: "Boost", bury: "Bury", hide: "Hide" };
const DONE = { pin: "Pinned", boost: "Boosted", bury: "Buried", hide: "Hidden" };

type RuledProduct = Product & { rule?: Action };
type Results = Omit<SearchResults, "products"> & { products: RuledProduct[] };
interface Data {
  q: string;
  results: Results;
  /** The rule of the visitor gave no answer, so the list is the one without it. */
  isRuleDown?: true;
}

const textOf = (request: Request) => new URL(request.url).searchParams.get("q")?.trim() ?? "";
const signalOf = ({ signal }: Request) =>
  AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);

async function search(request: Request, from: Primrow): Promise<Data> {
  const q = textOf(request);
  const parameters = toParameters<NonNullable<SearchParameters["sort"]>>(request.url);
  try {
    return { q, results: await from.search({ q, ...parameters }, { signal: signalOf(request) }) };
  } catch (error) {
    request.signal.throwIfAborted();
    const status = error instanceof PrimrowError && error.status < 500 ? error.status : 503;
    throw data(null, { status });
  }
}

async function searchWithRule(
  request: Request,
  { giftsFirst, choices }: OwnRule,
): Promise<Results> {
  const body: RuleRequest = {
    giftsFirst,
    choices: Object.fromEntries(choices.map(({ id, action }) => [id, action])),
  };
  const answer = await fetch(`/rule${new URL(request.url).search}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: signalOf(request),
  });
  if (!answer.ok) throw new Error(`Status ${answer.status}`);
  return answer.json();
}

export const loader = ({ request }: Route.LoaderArgs) => search(request, serverPrimrow);

export async function clientLoader({ request }: Route.ClientLoaderArgs): Promise<Data> {
  const q = textOf(request);
  const rule = readRule(q);
  const hasAction = rule.giftsFirst || rule.choices.length > 0;
  if (!q || !rule.isOn || !hasAction) return search(request, primrow);
  try {
    return { q, results: await searchWithRule(request, rule) };
  } catch {
    request.signal.throwIfAborted();
    return { ...(await search(request, primrow)), isRuleDown: true };
  }
}

export default function Search({ loaderData: { q, results, isRuleDown } }: Route.ComponentProps) {
  const rule = useRule(q);
  const { revalidate } = useRevalidator();
  function change(next: Partial<OwnRule>) {
    saveRule(q, { ...rule, ...next });
    revalidate();
  }
  /** The same action again removes it. */
  function choose({ id, title }: Pick<Product, "id" | "title">, action: Action) {
    const old = rule.choices.find((one) => one.id === id);
    const others = rule.choices.filter((one) => one.id !== id);
    const choices = old?.action === action ? others : [...others, { id, title, action }];
    change({ isOn: true, choices });
  }
  const { products, total, partial, filters = [] } = results;
  return (
    <>
      <title>{q ? `Search: ${q}` : "All products"}</title>
      <meta name="robots" content="noindex" />
      <h1>{q ? `Results for “${q}”` : "All products"}</h1>
      {partial && <p>No product has all these words. These have some of them:</p>}
      {q && (
        <RulePanel
          rule={rule}
          change={change}
          undo={(choice) => choose(choice, choice.action)}
          isDown={isRuleDown}
          // A price order ignores the places of a rule, but not its hidden products.
          hasEffect={products.some((one) => one.rule) || rule.choices.length > 0}
        />
      )}
      <Refine key={q}>
        <Filters filters={filters} orders={ORDERS} q={q} />
      </Refine>
      <p role="status">
        {total === 0 ? "No products found" : total === 1 ? "1 product" : `${total} products`}
      </p>
      <ul aria-label="Products" className="products">
        {products.map((product) => (
          <Tile key={product.id} product={product}>
            {product.rule && <p className="mark">{DONE[product.rule]}</p>}
            {q && (
              <div className="actions">
                {ACTIONS.map((action) => (
                  <button
                    key={action}
                    type="button"
                    aria-label={`${NAMES[action]} ${product.title}`}
                    aria-pressed={rule.choices.some(
                      (one) => one.id === product.id && one.action === action,
                    )}
                    onClick={() => choose(product, action)}
                  >
                    {NAMES[action]}
                  </button>
                ))}
              </div>
            )}
          </Tile>
        ))}
      </ul>
      <Pages results={results} />
    </>
  );
}

/** Closed at first, so that a visitor sees the products next to the rule. */
function Refine({ children }: { children: ReactNode }) {
  const { search } = useLocation();
  const [isOpen, setOpen] = useState(/[?&](filter\.|sort=)/.test(search));
  return (
    <details open={isOpen} onToggle={({ currentTarget }) => setOpen(currentTarget.open)}>
      <summary>Filters and order</summary>
      {children}
    </details>
  );
}

interface PanelProps {
  rule: OwnRule;
  change: (next: Partial<OwnRule>) => void;
  undo: (choice: OwnRule["choices"][number]) => void;
  isDown?: true | undefined;
  hasEffect: boolean;
}
function RulePanel({ rule, change, undo, isDown, hasEffect }: PanelProps) {
  const { isOn, giftsFirst, choices } = rule;
  return (
    <section className="rule" aria-labelledby="rule-title">
      <div className="rule-title">
        <h2 id="rule-title">You are the merchant</h2>
        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            checked={isOn}
            aria-checked={isOn}
            onChange={() => change({ isOn: !isOn })}
          />{" "}
          Use the rule
        </label>
      </div>
      <p>
        The rule operates for this search text. Change it here, or with the buttons below each
        product.
      </p>
      <label>
        <input
          type="checkbox"
          checked={giftsFirst}
          onChange={() => change({ isOn: true, giftsFirst: !giftsFirst })}
        />{" "}
        Gifts first
      </label>
      {choices.length > 0 && (
        <ul aria-label="Your changes">
          {choices.map((choice) => (
            <li key={choice.id}>
              {DONE[choice.action]}: {choice.title}{" "}
              <button
                type="button"
                aria-label={`Undo: ${choice.title}`}
                onClick={() => undo(choice)}
              >
                Undo
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status">
        {isDown
          ? "The rule does not operate now. This is the list without it."
          : isOn &&
            !hasEffect &&
            "This rule changes nothing in this list. Pin a product to try it."}
      </p>
    </section>
  );
}
