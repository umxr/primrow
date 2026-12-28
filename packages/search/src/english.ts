import type { Language } from "./languages.ts";

/** Words whose singular has no rule. The engine and `singularOf` use this list. */
const IRREGULAR = [
  "men, mens => man",
  "women, womens => woman",
  "children, childrens => child",
  "feet => foot",
  "teeth => tooth",
  "mice => mouse",
  "scarves => scarf",
  "knives => knife",
  "shelves => shelf",
  "leaves => leaf",
  "loaves => loaf",
  "halves => half",
  "calves => calf",
  "wolves => wolf",
  "bus, buses => bus",
  "gas, gases => gas",
  "lens, lenses => lens",
  "canvas, canvases => canvas",
  // These are not the plural of "short", "tight" and "good".
  "shorts => shorts",
  "tights => tights",
  "goods => goods",
];

const SINGULARS = new Map(
  IRREGULAR.flatMap((rule) => {
    const [plurals = "", singular = ""] = rule.split(" => ");
    return plurals.split(", ").map((plural) => [plural, singular] as const);
  }),
);

/**
 * Gives one form for the singular and the plural of an English word in small letters. The form is
 * not always a word. It is only equal for the words that the engine also makes equal.
 */
function singularOf(word: string): string {
  const own = word.replace(/'s?$/, "");
  const irregular = SINGULARS.get(own);
  if (irregular) return irregular;
  if (own.length < 3 || /(ss|us)$/.test(own)) return own;
  return own
    .replace(/(?<=(ss|x|ch|sh|zz))es$/, "")
    .replace(/(?<!s)s$/, "")
    .replace(/(?<=..)ie$/, "y")
    .replace(/(?<=o|x|ch|sh|zz)e$/, "");
}

/** A search for "no show socks" needs its "no", so "no" and "not" are not in this list. */
const SMALL_WORDS = new Set(
  (
    "a an and are as at be but by for from if in into is it its of on or our such that the their " +
    "then there these they this to was we will with you your"
  ).split(" "),
);

export const ENGLISH: Language = {
  name: "english",
  code: "en",
  smallWords: SMALL_WORDS,
  irregularWords: IRREGULAR,
  hasMainWord: true,
  keyOf: singularOf,
};
