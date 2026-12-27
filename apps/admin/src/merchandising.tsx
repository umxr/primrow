import { type FormEvent, useEffect, useState } from "react";
import { useAnswer } from "./answer.ts";
import { type Market, type StoreFacts, useList, type Wanted } from "./list.ts";
import { ProductList } from "./product-list.tsx";
import type { List } from "./rules.ts";
import type { CallServer } from "./server.ts";

const MAX_COUNTRIES = 5;

/** A market has no name here, so its currency and its countries tell it. */
function labelOf({ currency, countries }: Market) {
  const more = countries.length - MAX_COUNTRIES;
  const names = countries.toSorted().slice(0, MAX_COUNTRIES).join(", ");
  return `${currency}: ${names}${more > 0 ? ` and ${more} more` : ""}`;
}

interface Collections {
  collections: { id: string; title: string; products: number }[];
  total: number;
}

function FindCollection({
  callServer,
  selected,
  onSelect,
}: {
  callServer: CallServer;
  selected: string | undefined;
  onSelect: (list: List) => void;
}) {
  const [text, setText] = useState("");
  const query = new URLSearchParams({ q: text.trim(), limit: "10" });
  const { data, error } = useAnswer<Collections>(callServer, `/v1/collections?${query}`);
  return (
    <div>
      <label>
        Find a collection{" "}
        <input
          type="search"
          autoComplete="off"
          maxLength={200}
          value={text}
          onChange={({ target }) => setText(target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <ul className="results" aria-label="Collections">
        {data?.collections.map(({ id, title, products }) => (
          <li key={id}>
            <button
              type="button"
              aria-pressed={id === selected}
              onClick={() => onSelect({ collection: id, title })}
            >
              {title} <span className="detail">{products.toLocaleString("en")}</span>
            </button>
          </li>
        ))}
      </ul>
      {data && (
        <p className="detail" aria-live="polite">
          {data.total > data.collections.length
            ? `${data.collections.length} of ${data.total.toLocaleString("en")} collections. Write a part of the title.`
            : data.total === 0 && "No collection has this title."}
        </p>
      )}
    </div>
  );
}

/** Here a person gives the products of a collection or of a search their place. */
function Lists({
  callServer,
  canEdit,
  store: { locale, markets },
}: {
  callServer: CallServer;
  canEdit: boolean;
  store: StoreFacts;
}) {
  const [wanted, setWanted] = useState<Wanted>();
  const [market, setMarket] = useState(markets[0]?.id ?? "");
  const { view, error, isPublished, canPublish, isBusy, change, publish } = useList(
    callServer,
    locale,
    wanted,
  );
  const select = (list: List) => setWanted({ list, market, pages: 1 });

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get("text")).trim();
    if (text) select({ text });
  }

  const alert = error && <p role="alert">{error}</p>;
  const list = wanted?.list;
  /** After an error, the old list must not stay below the name of the list that the person selected. */
  const isOther =
    view?.wanted.market !== wanted?.market ||
    JSON.stringify(view?.wanted.list) !== JSON.stringify(list);
  const shown = error && isOther ? undefined : view;
  return (
    <>
      <section aria-labelledby="merchandising">
        <h2 id="merchandising">Merchandising</h2>
        <p className="detail">
          Select a collection, or write a text that shoppers search for. Then give its products a
          place.
        </p>
        <div className="choices">
          <FindCollection
            callServer={callServer}
            selected={list && "collection" in list ? list.collection : undefined}
            onSelect={select}
          />
          <form onSubmit={search}>
            <label>
              Search text <input name="text" type="search" required maxLength={200} />
            </label>
            <button type="submit">Show</button>
          </form>
          {markets.length > 1 && (
            <label>
              Market{" "}
              <select
                value={market}
                onChange={({ target }) => {
                  setMarket(target.value);
                  if (wanted) setWanted({ ...wanted, market: target.value, pages: 1 });
                }}
              >
                {markets.map((one) => (
                  <option key={one.id} value={one.id}>
                    {labelOf(one)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </section>
      {!shown && (alert || (wanted && <p>Reading the products…</p>))}
      {shown && (
        <ProductList
          // The fields of a list belong to this list only.
          key={JSON.stringify(shown.wanted.list)}
          {...{ callServer, locale, canEdit, view: shown, change, isBusy }}
          onMore={() => setWanted({ ...shown.wanted, pages: shown.wanted.pages + 1 })}
        >
          <div className="bar draft">
            {alert}
            <p role="status" className={isPublished ? "" : "note"}>
              {isPublished
                ? "Published. Shoppers see a change after 10 seconds at most."
                : canPublish &&
                  (canEdit
                    ? "Your store has changes that shoppers do not see. “Publish” sends all of them, also those of other people and other lists."
                    : "Your store has changes that shoppers do not see.")}
            </p>
            {canEdit && (
              // With "disabled", the button would lose the focus after the person used it.
              <button
                type="button"
                className="main"
                aria-disabled={!canPublish}
                onClick={() => canPublish && publish()}
              >
                Publish
              </button>
            )}
          </div>
        </ProductList>
      )}
    </>
  );
}

export function Merchandising({
  callServer,
  canEdit,
}: {
  callServer: CallServer;
  canEdit: boolean;
}) {
  const [store, setStore] = useState<StoreFacts>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    callServer<StoreFacts>("GET", "/v1/store").then(setStore, (error: Error) =>
      setError(error.message),
    );
  }, [callServer]);

  if (error) return <p role="alert">{error}</p>;
  if (!store) return <p>Reading your store…</p>;
  if (store.markets.length === 0) {
    return <p role="alert">Your store has no market yet. Load this page again after the import.</p>;
  }
  return <Lists {...{ callServer, canEdit, store }} />;
}
