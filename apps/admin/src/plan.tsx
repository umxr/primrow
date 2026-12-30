import { useAnswer } from "./answer.ts";
import type { CallServer } from "./server.ts";

export interface StoreUsage {
  products: number;
  /** The newest month is first. A month without a use is not in the list. */
  months: { month: string; searches: number; collections: number; suggestions: number }[];
  /** Absent for a store without a maximum. */
  plan?: { name: string; maxProducts: number; maxSearches: number };
}

/** The merchant then has time to decide before the maximum. */
const NEAR = 0.8;

/** Tells when the store comes near a maximum of its plan. Reports shows an error of the server. */
export function PlanNote({ callServer }: { callServer: CallServer }) {
  const { data } = useAnswer<StoreUsage>(callServer, "/v1/usage");
  if (!data?.plan) return null;
  const { name, maxProducts, maxSearches } = data.plan;
  const thisMonth = new Date().toISOString().slice(0, 7);
  const searches = data.months.find(({ month }) => month === thisMonth)?.searches ?? 0;
  const uses = [
    { used: data.products, max: maxProducts, what: "products" },
    { used: searches, max: maxSearches, what: "searches of this month" },
  ];
  const above = uses.filter(({ used, max }) => used > max);
  const shown = above.length > 0 ? above : uses.filter(({ used, max }) => used >= NEAR * max);
  if (shown.length === 0) return null;
  const numbers = shown.map(
    ({ used, max, what }) =>
      `${used.toLocaleString("en-GB")} of the ${max.toLocaleString("en-GB")} ${what}`,
  );
  return (
    <p role="note" aria-label="Your plan" className="note">
      Your store is {above.length > 0 ? "above" : "near"} the maximum of its plan {name}:{" "}
      {numbers.join(" and ")}. Your search does not stop. For a larger plan, ask the person who
      operates this Primrow server.
    </p>
  );
}
