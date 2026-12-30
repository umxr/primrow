import { describe, expect, it } from "vitest";
import {
  actionOf,
  addCondition,
  conditionsOf,
  describe as describeCondition,
  joinRules,
  pinBeside,
  plansOf,
  type Rule,
  removeCondition,
  setAction,
  splitRules,
} from "./rules.ts";

const SUMMER = { collection: "c1", title: "Summer" };
const own: Rule = { collections: ["c1"], pin: ["a"] };
const shared: Rule = { name: "Both", collections: ["c1", "c2"], pin: ["b"] };
const other: Rule = { queries: ["hat"], pin: ["c"] };
const at = (rules: number[], otherTimes: number[] = [], otherMarkets: number[] = []) => ({
  ...{ rules, otherTimes, otherMarkets },
});
const tag = (...values: string[]) => ({ filter: "tag", values });

describe("the rules of a list", () => {
  it.each([
    ["none", [], []],
    ["only those of other lists", [other], []],
    ["the own one", [other, own], [1]],
    ["the own one before a shared one", [own, other, shared], [0, 2]],
    ["only a shared one", [other, shared], [1]],
  ])("stay as they are without a change: %s", (_, rules, places) => {
    expect(joinRules(splitRules(rules, at(places), SUMMER))).toEqual(rules);
  });

  it("have the own rule before each shared one, because the first rule wins", () => {
    const split = splitRules([other, shared, own], at([1, 2]), SUMMER);
    expect(split.own).toBe(own);
    expect(split.shared).toEqual([shared]);
    expect(joinRules(split)).toEqual([other, own, shared]);
  });

  it("get a new rule before the shared one, or at the end", () => {
    const pinned = { collections: ["c1"], pin: ["z"] };
    const change = (rules: Rule[], places: number[]) => {
      const split = splitRules(rules, at(places), SUMMER);
      return joinRules({ ...split, own: setAction(split.own, "z", "pin") });
    };
    expect(change([other, shared], [1])).toEqual([other, pinned, shared]);
    expect(change([other], [])).toEqual([other, pinned]);
  });

  it("have only one own rule. A second one is as a shared one", () => {
    const second = { collections: ["c1"], pin: ["b"] };
    const split = splitRules([own, second], at([0, 1]), SUMMER);
    expect([split.own, split.shared]).toEqual([own, [second]]);
  });

  it("have no plan for a sale as the own rule, because the page would change it for all times", () => {
    for (const times of [
      { startsAt: "2027-11-26T09:00:00Z" },
      { endsAt: "2027-11-30T09:00:00Z" },
    ]) {
      const plan = { ...own, ...times };
      const split = splitRules([plan, own], at([0, 1]), SUMMER);
      expect([split.own, split.shared]).toEqual([own, [plan]]);
      expect(splitRules([plan], at([0]), SUMMER).own).toEqual({ collections: ["c1"] });
    }
  });

  describe("with a sale", () => {
    const times = { startsAt: "2027-11-26T09:00:00Z", endsAt: "2027-11-30T09:00:00Z" };
    const sale = { ...own, ...times, pin: ["s"] };
    const pinned = (rules: Rule[], places: ReturnType<typeof at>, plan = {}) => {
      const split = splitRules(rules, places, SUMMER, plan);
      return joinRules({ ...split, own: setAction(split.own, "z", "pin") });
    };
    const more = (rule: Rule) => ({ ...rule, pin: [...(rule.pin ?? []), "z"] });

    it("keep the rule for all times behind the sale, also when the sale does not operate now", () => {
      expect(pinned([shared, sale, own], at([0, 2], [1]))).toEqual([shared, sale, more(own)]);
      expect(pinned([shared, sale, own], at([0, 1, 2]))).toEqual([shared, sale, more(own)]);
      const created = { collections: ["c1"], pin: ["z"] };
      expect(pinned([shared, sale], at([0], [1]))).toEqual([shared, sale, created]);
      // A sale behind the rule for all times is the decision of a program.
      expect(pinned([own, sale], at([0], [1]))).toEqual([more(own), sale]);
    });

    it("keep the rule for all times behind a sale for more than one list", () => {
      const both = { ...shared, ...times, pin: ["s"] };
      expect(pinned([shared, both, own], at([0, 2], [1]))).toEqual([shared, both, more(own)]);
      expect(pinned([shared, both, own], at([0, 1, 2]))).toEqual([shared, both, more(own)]);
      expect(pinned([own, both], at([0], [1]))).toEqual([more(own), both]);
      for (const part of [{ startsAt: times.startsAt }, { endsAt: times.endsAt }]) {
        const open = { ...shared, ...part };
        expect(pinned([open, own], at([1], [0]))).toEqual([open, more(own)]);
      }
    });

    it("put the sale that a person changes before the other rules of its time", () => {
      const other = { ...sale, startsAt: "2027-11-25T09:00:00Z" };
      expect(pinned([other, sale, own], at([0, 1, 2]), times)).toEqual([more(sale), other, own]);
    });

    it("find the sale also when the clock of the server is different", () => {
      expect(splitRules([sale, own], at([1], [0]), SUMMER, times).own).toBe(sale);
    });
  });

  describe("with a rule for one market", () => {
    const forUs = { ...own, markets: ["us"], pin: ["u"] };
    const pinned = (rules: Rule[], places: ReturnType<typeof at>, plan = {}) => {
      const split = splitRules(rules, places, SUMMER, plan);
      return joinRules({ ...split, own: setAction(split.own, "z", "pin") });
    };
    const more = { ...own, pin: ["a", "z"] };
    const created = { collections: ["c1"], pin: ["z"] };

    it("have it never as the own rule, because the page would change it as the one for all markets", () => {
      const split = splitRules([forUs, own], at([0, 1]), SUMMER);
      expect([split.own, split.shared]).toEqual([own, [forUs]]);
      expect(splitRules([forUs], at([0]), SUMMER).own).toEqual({ collections: ["c1"] });
      const times = { startsAt: "2027-11-26T09:00:00Z" };
      expect(
        plansOf(
          [
            { ...forUs, ...times },
            { ...own, ...times },
          ],
          [0, 1],
        ),
      ).toEqual([{ ...own, ...times }]);
    });

    it("keep the rule for all markets behind it, in each market", () => {
      expect(pinned([forUs, own], at([0, 1]))).toEqual([forUs, more]);
      expect(pinned([forUs], at([0]))).toEqual([forUs, created]);
      expect(pinned([forUs, shared], at([1], [], [0]))).toEqual([forUs, created, shared]);
      expect(pinned([shared, forUs, own], at([0, 2], [], [1]))).toEqual([shared, forUs, more]);
      // A rule for one market behind the rule for all markets is the decision of a program.
      expect(pinned([own, forUs], at([0, 1]))).toEqual([more, forUs]);
    });

    it("have it as the own rule only when the person selected its market", () => {
      expect(splitRules([own, forUs], at([0, 1]), SUMMER, { markets: ["us"] }).own).toBe(forUs);
      const empty = { collections: ["c1"], markets: ["uk"] };
      expect(splitRules([own, forUs], at([0], [], [1]), SUMMER, { markets: ["uk"] }).own).toEqual(
        empty,
      );
      const both = { ...forUs, markets: ["us", "uk"] };
      expect(splitRules([both], at([0]), SUMMER, { markets: ["us"] }).own).not.toBe(both);
    });

    it("put a new rule after the more special ones, and before the more usual ones", () => {
      const times = { startsAt: "2027-11-26T09:00:00Z" };
      const [US, sale] = [{ markets: ["us"] }, { ...own, ...times, pin: ["s"] }];
      // A sale in one market, a sale, a rule for one market, and the usual rule.
      expect(pinned([own], at([0]), US)).toEqual([{ ...created, ...US }, own]);
      expect(pinned([sale, own], at([1], [0]), US)).toEqual([sale, { ...created, ...US }, own]);
      expect(pinned([forUs, own], at([1], [], [0]), times)).toEqual([
        { ...created, ...times },
        forUs,
        own,
      ]);
      const special = { ...US, ...times };
      expect(pinned([sale, forUs, own], at([1, 2], [0]), special)).toEqual([
        { ...created, ...special },
        sale,
        forUs,
        own,
      ]);
      // A change of a rule that exists does not move it before the rule of a market that is not shown.
      expect(pinned([forUs, sale], at([1], [], [0]), times)).toEqual([
        forUs,
        { ...sale, pin: ["s", "z"] },
      ]);
    });

    it("put a new sale before it and before the usual rule", () => {
      const times = { startsAt: "2027-11-26T09:00:00Z" };
      const sale = { ...created, ...times };
      expect(pinned([forUs, own], at([0, 1]), times)).toEqual([sale, forUs, own]);
      expect(pinned([forUs, own], at([1], [], [0]), times)).toEqual([sale, forUs, own]);
      expect(pinned([own, forUs], at([0], [], [1]), times)).toEqual([sale, own, forUs]);
      // But a sale in one market keeps the first places.
      const forBoth = { ...forUs, ...times };
      expect(pinned([forBoth, own], at([1], [], [0]), times)).toEqual([forBoth, sale, own]);
      // A change of this sale does not move it before a rule that the person does not see.
      const known = { ...own, ...times };
      expect(pinned([forUs, known], at([1], [], [0]), times)).toEqual([
        forUs,
        { ...known, pin: ["a", "z"] },
      ]);
    });
  });

  it("keep the text of the rule when the person wrote an equal one", () => {
    const rule = { queries: ["Shirt"], pin: ["a"] };
    expect(splitRules([rule], at([0]), { text: "shirts" }).own).toBe(rule);
    expect(splitRules([], at([]), { text: "shirts" }).own).toEqual({ queries: ["shirts"] });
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
    [{ filter: "collection", values: ["c1", "c2"] }, "Collection: Title of c1, Title of c2"],
  ])("have a text for a person: %j", (condition, text) => {
    expect(describeCondition(condition, (id) => `Title of ${id}`)).toBe(text);
  });
});
