import { useId } from "react";
import { labelOf, type Market, type View } from "./list.ts";
import { hasAction } from "./rules.ts";

interface RuleMarketProps {
  view: View;
  markets: Market[];
  canEdit: boolean;
  onSelect: (isForMarket: boolean) => void;
}

/** A list has one rule for all markets, and one more rule for each market. */
export function RuleMarket({ view, markets, canEdit, onSelect }: RuleMarketProps) {
  const { wanted, rules, selectable } = view;
  const id = useId();
  const market = markets.find(({ id }) => id === wanted.market);
  const isForMarket = wanted.isForMarket ?? false;
  const hasRule = selectable.some((rule) => rule.markets && hasAction(rule));
  // A rule of the only market can be from a time when the store had more markets.
  if (!market || (markets.length < 2 && !hasRule && !isForMarket)) return null;
  const operatesToo = (forMarket: boolean) =>
    rules.shared.some((rule) => selectable.includes(rule) && Boolean(rule.markets) === forMarket);

  return (
    <div className="plans">
      {/* A label around the list would also have the texts of its options. */}
      <label htmlFor={id}>Who gets the rule</label>{" "}
      <select
        id={id}
        value={isForMarket ? "one" : "all"}
        onChange={({ target }) => onSelect(target.value === "one")}
      >
        <option value="all">All markets</option>
        <option value="one">Only {labelOf(market)}</option>
      </select>
      {!isForMarket && operatesToo(true) && (
        <p className="note">
          The rule for only this market also operates here. To change it, select it above.
        </p>
      )}
      {isForMarket && !wanted.plan && !hasAction(rules.own) && (
        <p className="note">
          There is no rule for only this market yet.
          {canEdit && " Pin, boost, bury or hide products below. Then click “Publish”."}
        </p>
      )}
      {isForMarket && operatesToo(false) && (
        <p className="detail">The shoppers of this market also get the rule for all markets.</p>
      )}
      {isForMarket && "collection" in wanted.list && (
        <p className="detail">
          Does your collection page show the usual product list of your theme? Then it does not get
          this rule, because Shopify has one order for all markets.
        </p>
      )}
    </div>
  );
}
