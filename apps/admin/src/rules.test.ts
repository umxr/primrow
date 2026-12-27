import { describe, expect, it } from "vitest";
import {
  actionOf,
  addCondition,
  conditionsOf,
  describe as describeCondition,
  joinRules,
  pinBeside,
  type Rule,
  removeCondition,
  setAction,
  splitRules,
} from "./rules.ts";

const SUMMER = { collection: "c1", title: "Summer" };
const own: Rule = { collections: ["c1"], pin: ["a"] };
const shared: Rule = { name: "Both", collections: ["c1", "c2"], pin: ["b"] };
const other: Rule = { queries: ["hat"], pin: ["c"] };
const tag = (...values: string[]) => ({ filter: "tag", values });

describe("the rules of a list", () => {
  it.each([
    ["none", [], []],
    ["only those of other lists", [other], []],
    ["the own one", [other, own], [1]],
    ["the own one before a shared one", [own, other, shared], [0, 2]],
    ["only a shared one", [other, shared], [1]],
  ])("stay as they are without a change: %s", (_, rules, places) => {
    expect(joinRules(splitRules(rules, places, SUMMER))).toEqual(rules);
  });

  it("have the own rule before each shared one, because the first rule wins", () => {
    const split = splitRules([other, shared, own], [1, 2], SUMMER);
    expect(split.own).toBe(own);
    expect(split.shared).toEqual([shared]);
    expect(joinRules(split)).toEqual([other, own, shared]);
  });

  it("get a new rule before the shared one, or at the end", () => {
    const pinned = { collections: ["c1"], pin: ["z"] };
    const change = (rules: Rule[], places: number[]) => {
      const split = splitRules(rules, places, SUMMER);
      return joinRules({ ...split, own: setAction(split.own, "z", "pin") });
    };
    expect(change([other, shared], [1])).toEqual([other, pinned, shared]);
    expect(change([other], [])).toEqual([other, pinned]);
  });

  it("have only one own rule. A second one is as a shared one", () => {
    const second = { collections: ["c1"], pin: ["b"] };
    const split = splitRules([own, second], [0, 1], SUMMER);
    expect([split.own, split.shared]).toEqual([own, [second]]);
  });

  it("have no plan for a sale as the own rule, because the page would change it for all times", () => {
    for (const times of [
      { startsAt: "2027-11-26T09:00:00Z" },
      { endsAt: "2027-11-30T09:00:00Z" },
    ]) {
      const plan = { ...own, ...times };
      const split = splitRules([plan, own], [0, 1], SUMMER);
      expect([split.own, split.shared]).toEqual([own, [plan]]);
      expect(splitRules([plan], [0], SUMMER).own).toEqual({ collections: ["c1"] });
    }
  });

  it("keep the text of the rule when the person wrote an equal one", () => {
    const rule = { queries: ["Shirt"], pin: ["a"] };
    expect(splitRules([rule], [0], { text: "shirts" }).own).toBe(rule);
    expect(splitRules([], [], { text: "shirts" }).own).toEqual({ queries: ["shirts"] });
  });
});

describe("one product", () => {
  it("has one action, and the last one wins", () => {
    let rule: Rule = { collections: ["c1"] };
    for (const action of ["boost", "hide", "pin", "bury"] as const) {
      rule = setAction(rule, "a", action);
      expect(actionOf(rule, "a")).toBe(action);
    }
    expect(rule).toEqual({ collections: ["c1"], bury: [{ products: ["a"] }] });
    expect(setAction(rule, "a", undefined)).toEqual({ collections: ["c1"] });
  });

  it("shares its part of the rule with other products", () => {
    const rule: Rule = { hide: [{ products: ["a", "b"] }, tag("old"), { products: ["c"] }] };
    expect(setAction(rule, "d", "hide").hide).toEqual([
      tag("old"),
      { products: ["a", "b", "c", "d"] },
    ]);
    expect(setAction(rule, "a", undefined).hide).toEqual([
      { products: ["b"] },
      tag("old"),
      { products: ["c"] },
    ]);
    expect(setAction(rule, "c", undefined).hide).toEqual([{ products: ["a", "b"] }, tag("old")]);
  });

  it("gives the same rule when nothing changes, so that the page saves nothing", () => {
    expect(setAction(own, "a", "pin")).toBe(own);
    expect(setAction(own, "b", undefined)).toBe(own);
    expect(pinBeside(own, "a", "before", "a")).toBe(own);
  });

  it("goes before or after a different pinned product", () => {
    const rule: Rule = { pin: ["a", "b", "c"], hide: [{ products: ["d"] }] };
    expect(pinBeside(rule, "c", "before", "a").pin).toEqual(["c", "a", "b"]);
    expect(pinBeside(rule, "a", "after", "b").pin).toEqual(["b", "a", "c"]);
    expect(pinBeside(rule, "a", "after", "c").pin).toEqual(["b", "c", "a"]);
    expect(pinBeside(rule, "d", "after", "a")).toEqual({ pin: ["a", "d", "b", "c"] });
  });
});

describe("many products", () => {
  it("get a rule one time, and lose it again", () => {
    const rule = addCondition(own, "boost", tag("new"));
    expect(rule).toEqual({ ...own, boost: [tag("new")] });
    expect(addCondition(rule, "boost", tag("new"))).toBe(rule);
    expect(removeCondition(rule, "boost", tag("new"))).toEqual(own);
    expect(removeCondition(rule, "boost", tag("old"))).toEqual(rule);
  });

  it("are not the products with an own action", () => {
    const rule: Rule = {
      hide: [tag("old")],
      boost: [{ products: ["a"] }, tag("new")],
    };
    expect(conditionsOf(rule)).toEqual([
      { action: "boost", condition: tag("new") },
      { action: "hide", condition: tag("old") },
    ]);
  });

  it.each([
    [tag("new", "sale"), "Tag: new, sale"],
    [{ filter: "available", values: ["false"] }, "Availability: Sold out"],
    [{ filter: "option.Color", values: ["Red"] }, "Color: Red"],
    [{ filter: "metafield.my.fabric", values: ["Wool"] }, "my.fabric: Wool"],
    [tag("1", "2", "3", "4", "5", "6", "7"), "Tag: 1, 2, 3, 4, 5 and 2 more"],
  ])("have a text for a person: %j", (condition, text) => {
    expect(describeCondition(condition)).toBe(text);
  });
});
