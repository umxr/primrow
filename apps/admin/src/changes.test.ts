import { expect, it } from "vitest";
import { describeChanges, type RuleSet } from "./changes.ts";

const shirt = { queries: ["shirt"] };
const hat = { queries: ["hat"] };
const changesOf = (before: RuleSet["rules"], after: RuleSet["rules"]) =>
  describeChanges({ rules: before }, { rules: after }, (id) => id);

it("compares each of two rules for the same text", () => {
  const first = { ...shirt, pin: ["1"] };
  const before = [first, { ...shirt, hide: [{ products: ["2"] }] }];
  const after = [first, { ...shirt, hide: [{ products: ["2", "3"] }] }];
  expect(changesOf(before, after)).toEqual(["“shirt”: Hide has 1 more product."]);
  // The first rule goes away, and not the products of both.
  expect(changesOf([first, first], [first])).toEqual(["“shirt”: the rule is gone."]);
});

it("tells a different order only where it has an effect", () => {
  const boost = (...products: string[]) => [{ ...shirt, boost: [{ products }] }];
  expect(changesOf(boost("1", "2"), boost("2", "1"))).toEqual([]);
  const rules = [
    { ...shirt, pin: ["1"] },
    { ...hat, pin: ["2"] },
  ];
  expect(changesOf(rules, rules.toReversed())).toEqual(["The rules have a different order."]);
  // A new rule before the others does not change their order.
  const coat = { queries: ["coat"], pin: ["3"] };
  expect(changesOf(rules, [coat, ...rules])).toEqual(["“coat”: Pin has 1 more product."]);
});
