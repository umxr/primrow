import type { ListRules } from "./engine.ts";
import { allOf, isInIds, targetQueries } from "./opensearch-filters.ts";
import type { Query } from "./opensearch-words.ts";

/** What the products of a list have, before the rules of the merchant change the list. */
export interface Matches {
  /** Each product must have them. They have no effect on the order. */
  list?: Query[];
  /** The words of the shopper. A pinned product does not need them. */
  words?: Query[];
  /** A product that matches one of them is better. */
  better?: Query[];
}

export type WordMatches = Matches & Required<Pick<Matches, "words">>;

/**
 * A score has only 24 bits. When we add a large number to it, two almost equal scores become equal,
 * and the products change places. When we multiply it by a power of two, it keeps all of its bits.
 * One level is more than the best score divided by the worst one: with 250,000 products, a text of
 * 2 MB gives 2^45. All levels are in the range of a score, which is from 2^-126 to 2^127.
 */
const LEVEL = 2 ** 60;
const PINNED = 2 ** 80;

const withScore = (filter: Query, boost: number): Query => ({ constant_score: { filter, boost } });
const anyOf = (should: Query[]): Query => ({ bool: { should } });

export const hasLevels = ({ pin, bury, boost }: ListRules) =>
  pin.length + bury.length + boost.length > 0;

/** All products of the list, without an order. */
export function matchingQueries(
  { list = [], words = [] }: Matches,
  { hide, pin }: ListRules,
): Query[] {
  const isPinned = pin.length > 0 && words.length > 0;
  return [
    ...list,
    ...(isPinned ? [anyOf([allOf(words), isInIds(pin)])] : words),
    ...(hide.length > 0 ? [{ bool: { must_not: targetQueries(hide) } }] : []),
  ];
}

/**
 * The products of the list with a score that has the level of each product: pinned, boosted, normal
 * or buried. In a level, the score has the order of the words.
 */
export function leveledQueries({ list, words = [], better = [] }: Matches, rules: ListRules) {
  const { pin, bury, boost } = rules;
  const byWords: Query = {
    bool: {
      must: words.length > 0 ? words : [{ match_all: {} }],
      should: better,
    },
  };
  const levels = [
    { targets: bury, weight: 1 / LEVEL },
    { targets: boost, weight: LEVEL },
  ].filter(({ targets }) => targets.length > 0);
  const withLevels: Query = {
    function_score: {
      query: byWords,
      functions: levels.map(({ targets, weight }) => ({
        filter: anyOf(targetQueries(targets)),
        weight,
      })),
      // A product that the merchant buries and boosts is buried.
      score_mode: "first",
      boost_mode: "multiply",
    },
  };
  return {
    filter: matchingQueries({ ...(list && { list }) }, rules),
    should: [
      levels.length > 0 ? withLevels : byWords,
      ...pin.map((id, place) => withScore(isInIds([id]), PINNED * (pin.length - place))),
    ],
    minimum_should_match: 1,
  };
}
