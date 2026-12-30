import { type ReactNode, useEffect, useState } from "react";
import { useAnswer } from "./answer.ts";
import { labelOf, type StoreFacts } from "./list.ts";
import { OrderTracking, type OrderTrackingProps } from "./order-tracking.tsx";
import type { StoreUsage } from "./plan.tsx";

interface Numbers {
  searches: number;
  withoutResults: number;
  clickRate: number | null;
  cartRate: number | null;
  conversionRate: number | null;
  revenue: { currency: string; amount: string }[];
}
type Day = Numbers & { day: string; incomplete: boolean };
interface Report {
  total: Numbers & { suggestions: number };
  days: Day[];
  texts: (Numbers & { text: string })[];
}

/**
 * Not more than 90 days. For older days, the server also removes rare texts and texts with few uses, and
 * this page tells only that a text can contain personal data.
 */
const TIMES = [7, 30, 90];
const DAY_MS = 86_400_000;

const numberOf = (value: number) => value.toLocaleString("en-GB");
const searchesOf = (value: number) => `${numberOf(value)} ${value === 1 ? "search" : "searches"}`;
function rateOf(value: number | null) {
  if (value === null) return "–";
  if (value > 0 && value < 0.0005) return "< 0.1%";
  return value.toLocaleString("en-GB", { style: "percent", maximumFractionDigits: 1 });
}
const moneyOf = ({ currency, amount }: Numbers["revenue"][number]) =>
  Number(amount).toLocaleString("en-GB", { style: "currency", currency });
/** The days of the report are in UTC. */
const dayOf = (day: string) =>
  new Date(day).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });

/** The smallest one of 2, 4, 10, 20, 40, 100 and so on that is not below the value. */
function topOf(value: number) {
  for (let step = 1; ; step *= 10) {
    const top = [2, 4, 10].find((one) => one * step >= value);
    if (top) return top * step;
  }
}

const Revenue = ({ revenue }: Pick<Numbers, "revenue">) =>
  revenue.map((one) => <div key={one.currency}>{moneyOf(one)}</div>);

function Chart({ days }: { days: Day[] }) {
  /** Only the name, because a new report has other numbers for the same day, or not this day. */
  const [selected, setSelected] = useState<string>();
  const shown = days.find(({ day }) => day === selected);
  const top = topOf(Math.max(...days.map(({ searches }) => searches)));
  const [first, last] = [days[0], days.at(-1)];
  return (
    <figure className="chart">
      <figcaption>
        Searches of each day{" "}
        <span className="detail">
          {shown &&
            `${dayOf(shown.day)}: ${searchesOf(shown.searches)}, ${numberOf(shown.withoutResults)} without results${shown.incomplete ? ", not complete" : ""}`}
        </span>
      </figcaption>
      <div className="plot">
        <span>{numberOf(top)}</span>
        <span>{numberOf(top / 2)}</span>
        <span>0</span>
        <div
          role="img"
          aria-label="Searches of each day. The table below has the same numbers."
          onPointerLeave={({ pointerType }) => {
            // A finger always leaves, and the person reads the numbers after that.
            if (pointerType === "mouse") setSelected(undefined);
          }}
        >
          {days.map((day) => (
            <div key={day.day} data-day={day.day} onPointerEnter={() => setSelected(day.day)}>
              <i style={{ height: `${(day.searches / top) * 100}%` }} />
            </div>
          ))}
        </div>
      </div>
      <p className="ends">
        <span>{first && dayOf(first.day)}</span>
        <span>{last && dayOf(last.day)}</span>
      </p>
    </figure>
  );
}

const HEADINGS = [
  "Searches",
  "Without results",
  "Click rate",
  "Cart rate",
  "Order rate",
  "Revenue",
];
interface TableProps<Row> {
  name: string;
  first: string;
  rows: Row[];
  nameOf: (row: Row) => string;
}
function Table<Row extends Numbers>({ name, first, rows, nameOf }: TableProps<Row>) {
  return (
    <div className="wide">
      <table className="numbers" aria-label={name}>
        <thead>
          <tr>
            {[first, ...HEADINGS].map((heading) => (
              <th key={heading} scope="col">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={nameOf(row)}>
              <th scope="row">{nameOf(row)}</th>
              <td>{numberOf(row.searches)}</td>
              <td>{numberOf(row.withoutResults)}</td>
              <td>{rateOf(row.clickRate)}</td>
              <td>{rateOf(row.cartRate)}</td>
              <td>{rateOf(row.conversionRate)}</td>
              <td>
                <Revenue revenue={row.revenue} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The operator of the server can permit more events. A merchant can only know that some are missing. */
function MissingEvents({ days }: { days: Day[] }) {
  const incomplete = days.filter((day) => day.incomplete);
  const last = incomplete.at(-1);
  if (!last) return null;
  const when =
    incomplete.length === 1
      ? `on ${dayOf(last.day)}`
      : `on ${incomplete.length} days, most recently on ${dayOf(last.day)}`;
  return (
    <p>
      Primrow did not count all searches, clicks and orders {when}. The store reached its maximum
      number of events for one day, so the true numbers are higher.
    </p>
  );
}

function Results({ report, only }: { report: Report; only: boolean }) {
  const { total, days, texts } = report;
  if (total.searches + total.suggestions === 0) return <p>There are no searches in these days.</p>;
  const none =
    total.withoutResults > 0
      ? `Primrow did not keep the texts of ${searchesOf(total.withoutResults)} without results, because they can contain personal data.`
      : "No text of these days was without results.";
  const tiles: [name: string, value: ReactNode][] = [
    ["Searches", numberOf(total.searches)],
    ["Without results", numberOf(total.withoutResults)],
    ["Click rate", rateOf(total.clickRate)],
    ["Cart rate", rateOf(total.cartRate)],
    ["Order rate", rateOf(total.conversionRate)],
    ["Revenue", total.revenue.length > 0 ? <Revenue revenue={total.revenue} /> : "–"],
  ];
  return (
    <>
      <dl className="tiles">
        {tiles.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Chart days={days} />
      <details>
        <summary>Each day as a table</summary>
        <Table
          name="Searches of each day"
          first="Day"
          rows={days.toReversed()}
          nameOf={({ day, incomplete }) => dayOf(day) + (incomplete ? " (not complete)" : "")}
        />
      </details>
      <h3>{only ? "Texts without results" : "Most frequent texts"}</h3>
      {texts.length > 0 ? (
        <Table
          name={only ? "Most frequent texts without results" : "Most frequent texts"}
          first="Text"
          rows={texts}
          nameOf={({ text }) => text}
        />
      ) : (
        <p>{only ? none : "Primrow kept no text, because each one can contain personal data."}</p>
      )}
    </>
  );
}

const monthOf = (month: string) =>
  new Date(month).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** All shoppers are in these numbers, so they are higher than the ones of the report. */
function StoreUse({ data, error }: { data?: StoreUsage; error?: string }) {
  return (
    <>
      <h3>Use of your store</h3>
      {error && <p role="alert">{error}</p>}
      {data && (
        <p>
          Your store has {numberOf(data.products)} {data.products === 1 ? "product" : "products"} in
          Primrow. This number also has the products that shoppers cannot see, such as drafts.
        </p>
      )}
      {data?.plan && (
        <p>
          Your plan is {data.plan.name}, for {numberOf(data.plan.maxProducts)} products and{" "}
          {numberOf(data.plan.maxSearches)} searches each month. Only the search pages count for the
          plan. Your search does not stop above it.
        </p>
      )}
      {data?.months.length === 0 && <p>Primrow has not counted a search yet.</p>}
      {data && data.months.length > 0 && (
        <div className="wide">
          <table className="numbers" aria-label="Use of each month">
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col">Search pages</th>
                <th scope="col">Collection pages</th>
                <th scope="col">Suggestions</th>
              </tr>
            </thead>
            <tbody>
              {data.months.map(({ month, searches, collections, suggestions }) => (
                <tr key={month}>
                  <th scope="row">{monthOf(month)}</th>
                  <td>{numberOf(searches)}</td>
                  <td>{numberOf(collections)}</td>
                  <td>{numberOf(suggestions)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="detail">
        This table has all shoppers, also the ones who do not permit the analytics. Each page that
        Primrow gives counts, also the next page of a list or a page with a filter. So these numbers
        are not the searches of the report, and are usually higher. A month is a month in UTC.
      </p>
    </>
  );
}

/** Here a person sees what the shoppers search, and what each search brings. */
export function Reports(props: OrderTrackingProps) {
  const { callServer } = props;
  const [store, setStore] = useState<StoreFacts>();
  const [storeError, setStoreError] = useState<string>();
  const [time, setTime] = useState(30);
  const [market, setMarket] = useState("");
  const [only, setOnly] = useState(false);
  useEffect(() => {
    callServer<StoreFacts>("GET", "/v1/store").then(setStore, (error: Error) =>
      setStoreError(error.message),
    );
  }, [callServer]);

  const from = new Date(Date.now() - (time - 1) * DAY_MS).toISOString().slice(0, 10);
  const query = new URLSearchParams({
    from,
    ...(market && { market }),
    ...(only && { only: "withoutResults" }),
  });
  const wanted = `/v1/reports/searches?${query}`;
  const { data, error, path } = useAnswer<Report>(callServer, wanted);
  const isReading = path !== wanted;
  const usage = useAnswer<StoreUsage>(callServer, "/v1/usage");
  const markets = store?.markets ?? [];
  const problem = (isReading ? undefined : error) ?? storeError;
  return (
    <section aria-labelledby="reports">
      <h2 id="reports">Reports</h2>
      <div className="bar">
        <label>
          Time{" "}
          <select value={time} onChange={({ target }) => setTime(Number(target.value))}>
            {TIMES.map((days) => (
              <option key={days} value={days}>
                Last {days} days
              </option>
            ))}
          </select>
        </label>
        {markets.length > 1 && (
          <label>
            Market{" "}
            <select value={market} onChange={({ target }) => setMarket(target.value)}>
              <option value="">All</option>
              {markets.map((one) => (
                <option key={one.id} value={one.id}>
                  {labelOf(one)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Texts{" "}
          <select
            value={only ? "none" : ""}
            onChange={({ target }) => setOnly(target.value === "none")}
          >
            <option value="">All</option>
            <option value="none">Without results</option>
          </select>
        </label>
        <span role="status">{isReading && "Reading the numbers…"}</span>
      </div>
      {problem && <p role="alert">{problem}</p>}
      {data && <MissingEvents days={data.days} />}
      {data && <Results report={data} only={path?.includes("only=") ?? false} />}
      <p className="detail">
        The numbers have only the shoppers who permit the analytics. Primrow counts new searches
        every 10 minutes, and a day is a day in UTC. The rates are the parts of the searches that
        lead to a click, to the cart and to an order. The revenue is for the products that a shopper
        opened from a search or a suggestion. A text with 0 searches is a suggestion that a shopper
        opened.
      </p>
      <StoreUse {...usage} />
      {/* The answers above move it down, and a button that moves during a press gets no click. */}
      {path && usage.path && <OrderTracking {...props} />}
    </section>
  );
}
