import { type FormEvent, useEffect, useState } from "react";
import { useAnswer } from "./answer.ts";
import { DraftBar, type DraftBarProps } from "./draft-bar.tsx";
import { labelOf, type StoreFacts, useList, type Wanted } from "./list.ts";
import { ProductList } from "./product-list.tsx";
import type { List } from "./rules.ts";
import type { CallServer } from "./server.ts";
import { type AskPermission, ThemeOrder, useOrder } from "./theme-order.tsx";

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

interface ListStateProps {
  callServer: CallServer;
  askPermission: AskPermission | undefined;
  onLost: (message: string) => void;
  bar: Omit<DraftBarProps, "time">;
  /** The list of a search has none. */
  collectionId: string | undefined;
}

/** Tells where the shoppers have the last changes of this list, and when. */
function ListState({ bar, collectionId, ...others }: ListStateProps) {
  const theme = useOrder(others.callServer, collectionId, bar.isPublished);
  return (
    <>
      <DraftBar {...bar} time={theme.time} />
      {collectionId && (
        <ThemeOrder {...others} canEdit={bar.canEdit} {...{ collectionId, theme }} />
      )}
    </>
  );
}

interface MerchandisingProps {
  callServer: CallServer;
  canEdit: boolean;
  /** Tells about work that failed after the person opened a different view. */
  onLost: (message: string) => void;
  askPermission: AskPermission | undefined;
}

/** Here a person gives the products of a collection or of a search their place. */
function Lists({
  callServer,
  canEdit,
  onLost,
  askPermission,
  store: { locale, markets },
}: MerchandisingProps & { store: StoreFacts }) {
  const [wanted, setWanted] = useState<Wanted>();
  const [market, setMarket] = useState(markets[0]?.id ?? "");
  const { view, error, isPublished, canPublish, isBusy, change, publish } = useList(
    callServer,
    locale,
    wanted,
    onLost,
  );
  const select = (list: List) => setWanted({ list, market, pages: 1 });

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get("text")).trim();
    if (text) select({ text });
  }

  const list = wanted?.list;
  /** After an error, the old list must not stay below the name of the list that the person selected. */
  const isOther =
    view?.wanted.market !== wanted?.market ||
    JSON.stringify([view?.wanted.list, view?.wanted.plan]) !== JSON.stringify([list, wanted?.plan]);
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
      {!shown && (error ? <p role="alert">{error}</p> : wanted && <p>Reading the products…</p>)}
      {shown && (
        <ProductList
          // The fields of a list belong to this list only.
          key={JSON.stringify(shown.wanted.list)}
          {...{ callServer, locale, canEdit, view: shown, change, isBusy }}
          // The person can select a market before its list comes.
          onPlan={(plan) => setWanted({ ...shown.wanted, market, plan, pages: 1 })}
          onMore={() => setWanted({ ...shown.wanted, market, pages: shown.wanted.pages + 1 })}
        >
          <ListState
            {...{ callServer, askPermission, onLost }}
            bar={{ canEdit, isPublished, canPublish, publish, error }}
            collectionId={
              "collection" in shown.wanted.list ? shown.wanted.list.collection : undefined
            }
          />
        </ProductList>
      )}
    </>
  );
}

export function Merchandising({ callServer, ...others }: MerchandisingProps) {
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
  return <Lists {...{ callServer, store, ...others }} />;
}
