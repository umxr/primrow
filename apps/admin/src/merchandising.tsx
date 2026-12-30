import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { FindCollection } from "./collections.tsx";
import { DraftBar, type DraftBarProps } from "./draft-bar.tsx";
import { labelOf, type StoreFacts, useList, type Wanted } from "./list.ts";
import { ProductList } from "./product-list.tsx";
import type { List } from "./rules.ts";
import type { CallServer } from "./server.ts";
import { type AskPermission, SortedCollections, ThemeOrder, useOrder } from "./theme-order.tsx";

interface ListStateProps {
  callServer: CallServer;
  askPermission: AskPermission | undefined;
  onLost: (message: string) => void;
  bar: Omit<DraftBarProps, "time">;
  /** The list of a search has none. */
  collectionId: string | undefined;
  /** Shopify gets or loses our order for this collection. */
  onSorted: () => void;
}

/** Tells where the shoppers have the last changes of this list, and when. */
function ListState({ bar, collectionId, onSorted, ...others }: ListStateProps) {
  const theme = useOrder(others.callServer, collectionId, bar.isPublished);
  const state = theme.order?.state;
  const last = useRef(state);
  useEffect(() => {
    if (last.current !== state) onSorted();
    last.current = state;
  }, [state, onSorted]);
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
  /** Changes when an import ends. It is absent when the page cannot know this. */
  imports: number | undefined;
}

/** Here a person gives the products of a collection or of a search their place. */
function Lists({
  callServer,
  canEdit,
  onLost,
  askPermission,
  imports,
  store: { locale, markets },
}: MerchandisingProps & { store: StoreFacts }) {
  const [wanted, setWanted] = useState<Wanted>();
  const [market, setMarket] = useState(markets[0]?.id ?? "");
  const { view, error, isLost, isPublished, canPublish, isBusy, change, publish } = useList(
    callServer,
    locale,
    wanted,
    onLost,
  );
  const select = (list: List) => setWanted({ list, market, pages: 1 });
  const [sorts, setSorts] = useState(0);
  const onSorted = useCallback(() => setSorts((number) => number + 1), []);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = String(new FormData(event.currentTarget).get("text")).trim();
    if (text) select({ text });
  }

  const list = wanted?.list;
  /** After an error, the old list must not stay below the name of the list that the person selected. */
  const textOf = ({ pages, ...rest }: Partial<Wanted> = {}) =>
    JSON.stringify([rest.list, rest.market, rest.plan, rest.isForMarket ?? false]);
  const isOther = textOf(view?.wanted) !== textOf(wanted);
  const shown = error && !isLost && isOther ? undefined : view;
  /** The person can select a market, a plan and more before the list of the last choice comes. */
  function selectMore(shown: Wanted, part: Partial<Wanted>) {
    const isSame = wanted && JSON.stringify(wanted.list) === JSON.stringify(shown.list);
    setWanted({ ...(isSame ? wanted : { ...shown, market }), ...part });
  }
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
            label="Find a collection"
            listLabel="Collections"
            version={imports}
            selected={list && "collection" in list ? list.collection : undefined}
            onSelect={({ id, title }) => select({ collection: id, title })}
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
        <SortedCollections
          {...{ callServer, canEdit }}
          version={sorts}
          onSelect={({ id, title }) => select({ collection: id, title })}
        />
      </section>
      {!shown && (error ? <p role="alert">{error}</p> : wanted && <p>Reading the products…</p>)}
      {shown && (
        <ProductList
          // The fields of a list belong to this list only.
          key={JSON.stringify(shown.wanted.list)}
          {...{ callServer, locale, canEdit, markets, view: shown, change, isBusy }}
          onRule={(part) => selectMore(shown.wanted, { ...part, pages: 1 })}
          onMore={() => selectMore(shown.wanted, { pages: shown.wanted.pages + 1 })}
        >
          <ListState
            {...{ callServer, askPermission, onLost, onSorted }}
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
  const { imports } = others;
  const [store, setStore] = useState<StoreFacts>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let isNewest = true;
    callServer<StoreFacts>("GET", "/v1/store").then(
      (store) => isNewest && setStore(store),
      ({ message }: Error) => isNewest && setError(message),
    );
    return () => {
      isNewest = false;
    };
  }, [callServer, imports]);

  // The first answer stays after an error of the second one, because a person can work here already.
  if (!store) return error ? <p role="alert">{error}</p> : <p>Reading your store…</p>;
  if (store.markets.length === 0) {
    return (
      <p>
        Your collections come here after the import of your catalog.
        {imports === undefined && " Then load this page again."}
      </p>
    );
  }
  return <Lists {...{ callServer, store, ...others }} />;
}
