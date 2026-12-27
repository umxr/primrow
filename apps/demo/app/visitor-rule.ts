import type { Rule } from "@primrow/core";

export const ACTIONS = ["pin", "boost", "bury", "hide"] as const;
export type Action = (typeof ACTIONS)[number];

/** What the browser sends. It has no text of the visitor, only IDs of products. */
export interface RuleRequest {
  /** The campaign that the merchant of the demo prepared. */
  giftsFirst: boolean;
  /** The action for each product. The first pinned product is first. */
  choices: Record<string, Action>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Gives undefined for a request that the page of the demo cannot send. */
export function readRuleRequest(
  body: unknown,
  isProduct: (id: string) => boolean,
): RuleRequest | undefined {
  if (!isObject(body) || typeof body.giftsFirst !== "boolean" || !isObject(body.choices)) return;
  const all = Object.entries(body.choices);
  const isCorrect = all.every(
    ([id, action]) => isProduct(id) && ACTIONS.includes(action as Action),
  );
  if (!isCorrect || (all.length === 0 && !body.giftsFirst)) return;
  return body as unknown as RuleRequest;
}

export function toRule(q: string, { giftsFirst, choices }: RuleRequest): Rule {
  const idsWith = (wanted: Action) => Object.keys(choices).filter((id) => choices[id] === wanted);
  const targetsOf = (action: Action) => {
    const products = idsWith(action);
    return products.length > 0 ? [{ products }] : [];
  };
  return {
    queries: [q],
    pin: idsWith("pin"),
    boost: [...targetsOf("boost"), ...(giftsFirst ? [{ filter: "tag", values: ["gift"] }] : [])],
    bury: targetsOf("bury"),
    hide: targetsOf("hide"),
  };
}
