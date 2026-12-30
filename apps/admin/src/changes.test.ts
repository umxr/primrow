import { expect, it } from "vitest";
import { describeChanges, type RuleSet } from "./changes.ts";

const shirt = { queries: ["shirt"] };
const hat = { queries: ["hat"] };
const changesOf = (before: RuleSet["rules"], after: RuleSet["rules"]) =>
  describeChanges(
    { rules: before },
    { rules: after },
    (id) => id,
    (id) => `market ${id}`,
  );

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

it("knows a rule that did not change, also when a rule before it goes away", () => {
  const first = { ...shirt, pin: ["1"] };
  const second = { ...shirt, pin: ["2"] };
  expect(changesOf([first, second], [second])).toEqual(["“shirt”: the rule is gone."]);
  expect(changesOf([second], [first, second])).toEqual(["“shirt”: Pin has 1 more product."]);
  expect(changesOf([first, second], [second, first])).toEqual([
    "The rules have a different order.",
  ]);
  // The order of the texts of a rule has no effect.
  const both = { queries: ["shirt", "hat"], pin: ["1"] };
  expect(changesOf([both], [{ ...both, queries: ["hat", "shirt"] }])).toEqual([]);
});

it("tells the order also when a rule comes or goes", () => {
  const rules = [
    { ...shirt, pin: ["1"] },
    { ...hat, pin: ["2"] },
  ];
  const coat = { queries: ["coat"], pin: ["3"] };
  expect(changesOf(rules, [...rules.toReversed(), coat])).toEqual([
    "“coat”: Pin has 1 more product.",
    "The rules have a different order.",
  ]);
});

it("tells only the values that are different", () => {
  const boost = (...values: string[][]) => [
    { ...shirt, boost: values.map((one) => ({ filter: "tag", values: one })) },
  ];
  const tags = ["a", "b", "c", "d", "e"];
  expect(changesOf(boost([...tags, "f", "g"]), boost([...tags, "x", "y"]))).toEqual([
    "“shirt”: Boost now has products with Tag: x, y. Boost no longer has products with Tag: f, g.",
  ]);
  expect(changesOf(boost(tags), boost(tags.toReversed()))).toEqual([]);
  // Two parts have the same effect as one part with the values of both.
  expect(changesOf(boost(["a", "b"]), boost(["a"], ["b"]))).toEqual([]);
});

it("counts a product one time", () => {
  const hide = [{ products: ["1"] }, { products: ["1", "2"] }];
  expect(changesOf([], [{ ...shirt, hide }])).toEqual(["“shirt”: Hide has 2 more products."]);
  expect(changesOf([{ ...shirt, hide }], [{ ...shirt, hide: [{ products: ["1"] }] }])).toEqual([
    "“shirt”: Hide has 1 less product.",
  ]);
});

it("knows a rule whose times have a different time zone", () => {
  const before = [{ ...shirt, startsAt: "2027-01-01T09:00:00Z", pin: ["1"] }];
  const after = [{ ...shirt, startsAt: "2027-01-01T10:00:00+01:00", pin: ["1", "2"] }];
  expect(changesOf(before, after)).toEqual([expect.stringMatching(/Pin has 1 more product\.$/)]);
});

it("tells that a rule is only for some markets", () => {
  const forTwo = { ...shirt, markets: ["1", "2"], pin: ["1"] };
  const forAll = { ...shirt, pin: ["1"] };
  expect(changesOf([forAll], [forTwo, forAll])).toEqual([
    "“shirt” (only in 2 markets): Pin has 1 more product.",
  ]);
  // The order of the markets has no effect.
  const other = { ...forTwo, markets: ["2", "1"], pin: ["1", "2"] };
  expect(changesOf([forAll, forTwo], [forAll, other])).toEqual([
    "“shirt” (only in 2 markets): Pin has 1 more product.",
  ]);
  // The rule of the first market goes away, and the one of the second market has more.
  const [first, second] = [
    { ...shirt, markets: ["1"], pin: ["1"] },
    { ...shirt, markets: ["2"], pin: ["2"] },
  ];
  expect(changesOf([first, second], [{ ...second, pin: ["2", "3"] }])).toEqual([
    "“shirt” (only market 2): Pin has 1 more product.",
    "“shirt” (only market 1): the rule is gone.",
  ]);
  const plan = { ...forTwo, markets: ["1"], startsAt: "2027-01-01T09:00:00Z" };
  expect(changesOf([plan], [])).toEqual([
    expect.stringMatching(/^“shirt” \(only market 1, from .+\): the rule is gone\.$/),
  ]);
});

it("tells a new name, and a name that goes away", () => {
  const rule = { ...shirt, pin: ["1"] };
  expect(changesOf([rule], [{ ...rule, name: "Sale" }])).toEqual([
    "“shirt”: Its name is now “Sale”.",
  ]);
  expect(changesOf([{ ...rule, name: "Sale" }], [rule])).toEqual(["“shirt”: It has no name now."]);
});

it("does not tell the names in other languages when only their order is different", () => {
  const withLabels = (labels: Record<string, string>) => ({
    rules: [],
    filters: [{ name: "option.Color", groups: [{ value: "Blue", labels, values: ["Navy"] }] }],
  });
  const before = withLabels({ fr: "Bleu", de: "Blau" });
  const compare = (labels: Record<string, string>) =>
    describeChanges(
      before,
      withLabels(labels),
      (id) => id,
      (id) => id,
    );
  expect(compare({ de: "Blau", fr: "Bleu" })).toEqual([]);
  expect(compare({ de: "Blau", fr: "Bleue" })).toEqual([
    expect.stringContaining("“Blue” has other names in other languages."),
  ]);
});
