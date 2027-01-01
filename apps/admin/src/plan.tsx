import { type ReactNode, useContext } from "react";
import { useAnswer } from "./answer.ts";
import type { CallServer } from "./server.ts";
import { StoppedBy } from "./theme-order.tsx";
import { timeOf } from "./times.ts";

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

/** The plan for which the merchant pays in Shopify. Without a name, the server does not know it. */
export type Billing =
  /** The operator of the server and the merchant agree the plan. */
  | { state: "off" }
  /** Shopify did not tell the plan yet. The search can be stopped from before a new installation. */
  | { state: "unknown"; isStopped?: true; url?: string }
  | { state: "none"; stopsAt: string; isStopped: boolean; url: string }
  | { state: "trial"; plan?: string; endsAt: string; next?: { plan?: string }; url: string }
  | { state: "active"; plan?: string; renewsAt?: string; next?: { plan?: string }; url: string }
  | { state: "ending"; plan?: string; endsAt: string; url: string };

/** The server knows the new maximums of a store when it knows its plan, so the use comes second. */
export function useUsage(callServer: CallServer) {
  const billing = useAnswer<Billing>(callServer, "/v1/billing");
  const usage = useAnswer<StoreUsage>(callServer, billing.path && "/v1/usage");
  return { usage, billing: billing.data };
}

const numberOf = (value: number) => value.toLocaleString("en-GB");

export const isStoppedByPlan = (billing: Billing | undefined) =>
  billing !== undefined && "isStopped" in billing && billing.isStopped === true;

/** The frame of the app cannot show the page of Shopify, so it replaces the full window. */
const PlansLink = ({ url, children }: { url: string; children: string }) => (
  <a href={url} target="_top">
    {children}
  </a>
);

const Ending = ({ plan, endsAt }: { plan?: string; endsAt: string }) => (
  <>
    Your plan {plan && `${plan} `}is cancelled. It ends on {timeOf(endsAt)}. After it, your shoppers
    keep Primrow for 14 days.
  </>
);

/** Each new merchant sees this first, so it is an invitation and not a fault. */
function WithoutPlan({ stopsAt, isStopped }: { stopsAt: string; isStopped: boolean }) {
  const isByOperator = useContext(StoppedBy) === "operator";
  if (isByOperator) return "Your store has no plan.";
  if (isStopped)
    return "Your shoppers get Primrow as soon as your store has a plan. Until then, your theme shows the products of Shopify. All work in this app is already possible.";
  // The server stops nothing before Shopify confirms that there is no plan.
  const time = Date.parse(stopsAt) > Date.now() ? `on ${timeOf(stopsAt)}` : "soon";
  return `Your store has no plan. Primrow stops for your shoppers ${time}, and your theme then shows the products of Shopify. If your store has a plan before that, nothing changes for them.`;
}

/** A plan possibly exists, so this does not tell that the store has none. */
function WithoutAnswer() {
  const isByOperator = useContext(StoppedBy) === "operator";
  return isByOperator
    ? "Shopify did not tell your plan yet."
    : "Primrow is stopped for your shoppers, and waits for the answer of Shopify about your plan. If your store has a plan, your shoppers get Primrow after the answer. Until then, your theme shows the products of Shopify. All work in this app is already possible.";
}

/** In the first steps, in place of the work in the theme, which shows nothing during the stop. */
export function PlanStep({ stop, canEdit }: { stop: Billing; canEdit: boolean }) {
  const isByOperator = useContext(StoppedBy) === "operator";
  const isUnknown = stop.state === "unknown";
  const reason = isUnknown ? "Shopify did not tell your plan yet." : "Your store has no plan.";
  const next = isUnknown
    ? "Primrow is stopped for your shoppers, and waits for the answer of Shopify about your plan."
    : "Your shoppers get Primrow as soon as your store has a plan.";
  return (
    <p className="detail">
      {isByOperator ? reason : `${next} You can do all other steps before that.`}{" "}
      {canEdit && "url" in stop && stop.url && (
        <PlansLink url={stop.url}>{LINKS[stop.state]}</PlansLink>
      )}
    </p>
  );
}

/** The merchant then has time to decide before the maximum. */
const NEAR = 0.8;

function describeNear({ products, plan }: StoreUsage) {
  if (!plan) return undefined;
  const { name, maxProducts, maxSearches, searches } = plan;
  const near = [
    { used: products, max: maxProducts, what: "products" },
    { used: searches, max: maxSearches, what: "searches of this month" },
  ].filter(({ used, max }) => used >= NEAR * max);
  if (near.length === 0) return undefined;
  const numbers = near.map(
    ({ used, max, what }) => `${numberOf(used)} of the ${numberOf(max)} ${what}`,
  );
  const isAbove = near.some(({ used, max }) => used > max);
  return `Your store uses ${numbers.join(" and ")} in its plan ${name}.${isAbove ? " This is above the maximum." : ""} Your search does not stop.`;
}

interface PlanProps extends ReturnType<typeof useUsage> {
  canEdit: boolean;
}

/** Tells the most important fact about the plan. Reports shows an error of the server. */
export function PlanNote({ usage, billing, canEdit }: PlanProps) {
  const link = (text: string) =>
    canEdit &&
    billing &&
    "url" in billing &&
    billing.url && <PlansLink url={billing.url}>{text}</PlansLink>;
  const show = (text: ReactNode, action: ReactNode) => (
    <p role="note" aria-label="Your plan" className="note">
      {text} {action}
    </p>
  );
  if (billing?.state === "none") return show(<WithoutPlan {...billing} />, link("Select a plan"));
  if (billing?.state === "unknown" && billing.isStopped)
    return show(<WithoutAnswer />, link("See the plans"));
  if (billing?.state === "ending") return show(<Ending {...billing} />, link("Select a plan"));
  const near = usage.data && describeNear(usage.data);
  if (!near) return null;
  return show(
    near,
    billing?.state === "off"
      ? "For a larger plan, ask the person who operates this Primrow server."
      : link("Change the plan"),
  );
}

function describeChange(billing: Billing) {
  if (!("next" in billing) || !billing.next) return undefined;
  const to = billing.next.plan ? ` to ${billing.next.plan}` : "";
  const on =
    billing.state === "active" && billing.renewsAt ? ` on ${timeOf(billing.renewsAt)}` : " later";
  return `Your plan changes${to}${on}.`;
}

const LINKS = {
  unknown: "See the plans",
  none: "Select a plan",
  ending: "Select a plan",
  trial: "Change the plan",
  active: "Change the plan",
};

interface YourPlanProps {
  plan: StoreUsage["plan"];
  /** Absent when the server did not tell it. */
  billing: Billing | undefined;
  canEdit: boolean;
}

/** The part of Reports about the plan, for a store that has one or can select one. */
export function YourPlan({ plan, billing, canEdit }: YourPlanProps) {
  const isOff = !billing || billing.state === "off";
  if (!plan && isOff) return null;
  const isPaid = !isOff && ["trial", "active", "ending"].includes(billing.state);
  return (
    // biome-ignore lint/a11y/useSemanticElements: A section is a card, and this is a part of one.
    <div role="group" aria-labelledby="your-plan">
      <h3 id="your-plan">Your plan</h3>
      {plan && (
        <p>
          Your plan is {plan.name}, for {numberOf(plan.maxProducts)} products and{" "}
          {numberOf(plan.maxSearches)} searches each month. Only the search pages count for the
          plan. Your search does not stop above it.
        </p>
      )}
      {!plan && isPaid && (
        <p>Your store has a plan, but this Primrow server does not know its maximums.</p>
      )}
      {!isOff && (
        <p>
          {billing.state === "unknown" &&
            (billing.isStopped ? (
              <WithoutAnswer />
            ) : (
              "Shopify did not tell your plan yet. Look again later."
            ))}
          {billing.state === "none" && <WithoutPlan {...billing} />}
          {billing.state === "trial" && `Your trial ends on ${timeOf(billing.endsAt)}.`}
          {billing.state === "ending" && <Ending {...billing} />} {describeChange(billing)}{" "}
          {canEdit && billing.url && (
            <PlansLink url={billing.url}>{LINKS[billing.state]}</PlansLink>
          )}
        </p>
      )}
    </div>
  );
}
