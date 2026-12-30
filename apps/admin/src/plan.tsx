import { useAnswer } from "./answer.ts";
import type { CallServer } from "./server.ts";

export interface StoreUsage {
  products: number;
  /** The newest month is first. A month without a use is not in the list. */
  months: { month: string; searches: number; collections: number; suggestions: number }[];
  /** Absent for a store without a maximum. */
  plan?: {
    name: string;
    maxProducts: number;
    maxSearches: number;
    /** In the present month, which the server knows better than this browser. */
    searches: number;
  };
}

/** The merchant then has time to decide before the maximum. */
const NEAR = 0.8;

/** Tells when the store comes near a maximum of its plan. Reports shows an error of the server. */
export function PlanNote({ callServer }: { callServer: CallServer }) {
  const { data } = useAnswer<StoreUsage>(callServer, "/v1/usage");
  if (!data?.plan) return null;
  const { name, maxProducts, maxSearches, searches } = data.plan;
  const near = [
    { used: data.products, max: maxProducts, what: "products" },
    { used: searches, max: maxSearches, what: "searches of this month" },
  ].filter(({ used, max }) => used >= NEAR * max);
  if (near.length === 0) return null;
  const numbers = near.map(
    ({ used, max, what }) =>
      `${used.toLocaleString("en-GB")} of the ${max.toLocaleString("en-GB")} ${what}`,
  );
  return (
    <p role="note" aria-label="Your plan" className="note">
      Your store uses {numbers.join(" and ")} in its plan {name}.
      {near.some(({ used, max }) => used > max) && " This is above the maximum."} Your search does
      not stop. For a larger plan, ask the person who operates this Primrow server.
    </p>
  );
}
