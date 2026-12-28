import type { Locale } from "@primrow/core";
import { ENGLISH } from "./english.ts";
import { GERMAN } from "./german.ts";

/** The rules for the words of a language. */
export interface Language {
  /** The analyzer of the engine has the same name. */
  name: string;
  /** The start of the locales, such as "en" for "en" and "en-GB". It is also a locale. */
  code: Locale;
  /** A product does not need these words. */
  smallWords: ReadonlySet<string>;
  /** Rules such as "men => man", which come before the rules of the engine. */
  irregularWords: string[];
  /**
   * True when the last word before a small word tells what the shopper wants: a "phone case" is a
   * case. Without this, only the full text can name a type.
   */
  hasMainWord: boolean;
  /** Keeps the type keys of this language apart from those of the others. */
  typeMark?: string;
  /**
   * Gives one form for the singular and the plural of a word in small letters without accents. The
   * form is not always a word. It is only equal for the words that the engine also makes equal.
   */
  keyOf: (word: string) => string;
  /**
   * Only for a language that writes "leather jacket" as one word. Gives the two parts of such a word
   * in small letters without accents. The head tells what the product is.
   */
  splitCompound?(word: string): { first: string; head: string } | undefined;
}

/** For each language without own rules. */
const OTHER: Language = {
  name: "words",
  code: "",
  smallWords: new Set(),
  irregularWords: [],
  hasMainWord: false,
  keyOf: (word) => word,
};

export const LANGUAGES_WITH_RULES: Language[] = [ENGLISH, GERMAN];
/** Each text has one form for each of these. */
export const LANGUAGES: Language[] = [...LANGUAGES_WITH_RULES, OTHER];

/** A regular expression for the engine and for `languageOf`. */
export const localesOfLanguage = ({ code }: Language) => `${code}([_-].*)?`;
const PATTERNS = LANGUAGES_WITH_RULES.map((language) => ({
  language,
  pattern: new RegExp(`^${localesOfLanguage(language)}$`, "i"),
}));
export const languageOf = (locale: Locale): Language =>
  PATTERNS.find(({ pattern }) => pattern.test(locale))?.language ?? OTHER;
