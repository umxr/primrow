import type { Locale } from "@primrow/core";
import { LANGUAGES, languageOf } from "./languages.ts";

const HYPHENS = "\\-\\u2010\\u2011";
/** One word can have these signs between its parts, such as "t-shirt", "men's" or "16:9". */
const SIGNS = `[${HYPHENS}'’.:·,;]`;
const EASTERN = "\\p{sc=Han}\\p{sc=Hiragana}[\\p{scx=Katakana}&&\\p{L}]";
/** A sign such as "½" or "™" is not a letter, because a product must not need it. */
const LETTER = `[[\\p{L}\\p{Nd}\\p{Nl}]--[${EASTERN}]]`;
/** Some languages need the two invisible characters \u200c and \u200d in a word. */
const PART = `${LETTER}[[\\p{L}\\p{M}\\p{Nd}\\p{Nl}_\\u200c\\u200d]--[${EASTERN}]]*`;
/** Chinese and Japanese have no spaces, so the engine makes a word of each of their characters. */
const WORDS = new RegExp(
  `[\\p{sc=Han}\\p{sc=Hiragana}]|[\\p{scx=Katakana}&&\\p{L}]+|${PART}(?:${SIGNS}${PART})*`,
  "gv",
);
/** The check before the first letter keeps the time short for a very long word. */
const WORDS_WITH_HYPHEN = new RegExp(`(?<!${LETTER})${PART}(?:[${HYPHENS}]${PART})+`, "gv");

const INVISIBLE = /[\p{Cf}--[\u200c\u200d]]/gv;
/** Gives each letter with an accent one form. Removes characters such as a soft hyphen from words. */
const clean = (text: string) => text.normalize("NFC").replace(INVISIBLE, "");

/** The engine makes two words of "linen,shirt", but one of "1,000". */
const BETWEEN_WORDS = /(?<!\p{Nd})[,;]|[,;](?!\p{Nd})/gu;
/** Each telephone writes a different one. The engine makes two words of "men‘s". */
const APOSTROPHES = /[‘’＇]/g;
/** Gives undefined for a text of signs only. */
const splitWords = (cleaned: string) =>
  cleaned.replace(APOSTROPHES, "'").replace(BETWEEN_WORDS, " ").match(WORDS) ?? undefined;

const ALL_SIGNS = new RegExp(SIGNS, "gv");
/** The engine makes this number of words at most. For example, "No.5" is two words. */
export const countParts = (word: string) => word.split(ALL_SIGNS).length;

const HYPHEN = new RegExp(`[${HYPHENS}]`, "g");
export const withoutHyphens = (word: string) => word.replace(HYPHEN, "");

/** Also gives "Tshirt" for a text with "T-shirt", because shoppers write such words in both forms. */
export function toSearchable(text: string): string[] {
  const cleaned = clean(text);
  return [cleaned, ...(cleaned.match(WORDS_WITH_HYPHEN) ?? []).map(withoutHyphens)];
}

const [NUMBER, LETTERS] = ["\\p{Nd}+(?:[.,]\\p{Nd}+)*", "[\\p{L}\\p{M}]+"];
/** A number and the word after it, for this file and for the engine. */
export const numberThenWord = (between: string) => `(${NUMBER})${between}([\\p{L}\\p{M}].*)`;
const NUMBER_THEN_WORD = new RegExp(`^${numberThenWord("")}$`, "u");
/** True for "16k", which can be the start of "16 kg". */
export const isNumberThenWord = (word: string) => NUMBER_THEN_WORD.test(word);
const NUMBER_ONLY = new RegExp(`^${NUMBER}$`, "u");
const LETTERS_ONLY = new RegExp(`^${LETTERS}$`, "u");
/** For example "16kg" or "spf50". A code such as "B07X9" has more than one border. */
const NUMBER_BORDER = new RegExp(
  `(?<=^${NUMBER})(?=${LETTERS}$)|(?<=^${LETTERS})(?=${NUMBER}$)`,
  "u",
);

/** Gives "16 kg" for "16kg", because shoppers and merchants write both. */
export function splitNumber(word: string): string | undefined {
  const parts = word.split(NUMBER_BORDER);
  return parts.length === 2 ? parts.join(" ") : undefined;
}
/** Gives "16kg" for the words "16" and "kg". */
export function joinNumber(first: string, second: string): string | undefined {
  const [number, letters] = NUMBER_ONLY.test(first) ? [first, second] : [second, first];
  return NUMBER_ONLY.test(number) && LETTERS_ONLY.test(letters) ? first + second : undefined;
}

/** The accents of Latin and Greek letters. Other marks are different letters, for example in Hindi. */
const ACCENTS = /([\p{sc=Latin}\p{sc=Greek}])[\u0300-\u036f]+/gu;
/** Small letters that the engine also reads as these ones, and that have no accent to remove. */
const PLAIN_LETTERS = new Map(
  Object.entries({ ß: "ss", æ: "ae", œ: "oe", ø: "o", đ: "d", ð: "d", þ: "th", ł: "l", ı: "i" }),
);
const SPECIAL_LETTERS = new RegExp(`[${[...PLAIN_LETTERS.keys()].join("")}]`, "g");
const plainLetters = (word: string) =>
  word
    .toLowerCase()
    .replace(SPECIAL_LETTERS, (letter) => PLAIN_LETTERS.get(letter) ?? letter)
    .normalize("NFD")
    .replace(ACCENTS, "$1")
    .normalize("NFC");

/** Two words with the same key are the same word for the engine. */
export const keysOf = (words: string[], locale: Locale): string[] =>
  words.map((word) => languageOf(locale).keyOf(plainLetters(withoutHyphens(word))));

/** Gives "leder" and "jacke" for "Lederjacke" in German. */
export const splitCompound = (word: string, locale: Locale) =>
  languageOf(locale).splitCompound?.(plainLetters(withoutHyphens(word)));

/** Gives "lederjacke" for the words "leder" and "jacke" in a language that writes them as one word. */
export const joinCompound = (first: string, second: string, locale: Locale): string | undefined =>
  languageOf(locale).splitCompound && LETTERS_ONLY.test(first) && LETTERS_ONLY.test(second)
    ? first + second
    : undefined;

/**
 * Two texts with the same key are the same text for a rule of the merchant. Capital letters, accents,
 * spaces, signs and hyphens make no difference, and in a language with rules also a plural.
 */
export function textKey(text: string, locale: Locale): string {
  const words = plainWordsOf(text);
  return words.map(languageOf(locale).keyOf).join(" ");
}

/** Gives the key of the text for each language, by the code of the language. */
export function textKeys(text: string): [code: Locale, key: string][] {
  const words = plainWordsOf(text);
  return LANGUAGES.map(({ code, keyOf }) => [code, words.map(keyOf).join(" ")]);
}

function plainWordsOf(text: string): string[] {
  const cleaned = clean(text);
  return (splitWords(cleaned) ?? [cleaned.trim()]).map((word) =>
    plainLetters(withoutHyphens(word)),
  );
}

const MAX_TYPE_WORDS = 5;
/** The engine refuses a long text when it also has the parts for the types. */
const MAX_WORDS_WITH_TYPE = 8;
/**
 * The start of each type key in a language that has a mark. In German, a "Dresser" has the form
 * "dress", and a shopper who writes a different language must not get it for "dress".
 */
export const typeMarkOf = (locale: Locale) => {
  const { typeMark = "" } = languageOf(locale);
  return typeMark;
};
/** One key for "T-Shirts", "t shirt" and "tshirt". */
const typeKey = (words: string[], locale: Locale) =>
  typeMarkOf(locale) + keysOf(words, locale).join("");
const textsOf = (words: SearchWord[]) => words.map(({ word }) => word);

/**
 * The keys of a product type. Each shopper can use its name, so they do not depend on the language of
 * the type: each language with rules has its own keys, and the last one is for all others.
 */
export function typeKeysOf(type: string): string[] {
  const keys = LANGUAGES.flatMap(({ code, hasMainWord }) => {
    // "Slip-On Shoes" is also "slip on shoes", and a search in English does not need the "on".
    const texts = hasMainWord ? [type, type.replace(HYPHEN, " ")] : [type];
    return texts.map((text) => typeKey(textsOf(wordsOf(text, code).needed), code));
  });
  return [...new Set(keys)];
}

/** Counts the small words between the others too, and "slip-on" as two words, as the engine does. */
function countWords(words: NeededWord[]): number {
  const small = (words.at(-1)?.place ?? 0) - (words[0]?.place ?? 0) + 1 - words.length;
  return words.reduce((sum, { word }) => sum + countParts(word), small);
}

/**
 * The last word tells what the shopper wants: a "phone case" is a case. A small word ends this part,
 * as in "bag for the gym". A size such as in "snowboard 158cm" is not the main word.
 */
function mainWordOf(words: NeededWord[]): NeededWord | undefined {
  const end = words.findIndex(({ place }, index) => words[index + 1]?.place !== place + 1);
  const first = words.slice(0, end + 1);
  return first.findLast(({ word }) => !/\p{N}/u.test(word)) ?? first.at(-1);
}

/**
 * The keys of the types that a text can name, each with its number of words in the text. "Winter
 * boots" can name "Boots" and "Winter Boots". In a language without rules, it is the full text,
 * because we do not know the main word.
 */
export function typeKeysIn(words: NeededWord[], locale: Locale): Map<string, number> {
  if (words.length > MAX_WORDS_WITH_TYPE) return new Map();
  const lengths = Array.from({ length: MAX_TYPE_WORDS }, (_, index) => index + 1);
  const main = mainWordOf(words);
  const groups = words
    .flatMap((_, start) => lengths.map((length) => words.slice(start, start + length)))
    .filter((group) =>
      main && languageOf(locale).hasMainWord ? group.includes(main) : group.length === words.length,
    );
  const keys = groups.map((group) => [typeKey(textsOf(group), locale), countWords(group)] as const);
  // A "Regenjacke" is also a product of the type "Jacken".
  const head = main && splitCompound(main.word, locale)?.head;
  return new Map([...(head ? [[typeKey([head], locale), 1] as const] : []), ...keys]);
}

/** False for a text of signs only. */
export const hasWord = (text: string) => splitWords(clean(text)) !== undefined;

export interface SearchWord {
  word: string;
  /** The shopper can continue to write the last word of the text. */
  isLast: boolean;
}

export interface NeededWord extends SearchWord {
  /** The index of the word in the text, which can also have small words. */
  place: number;
}

interface TextWords {
  /** A product must have each of these words. */
  needed: NeededWord[];
  /** A product with these words is better, for example "Vitamin A" for the text "vitamin a". */
  small: string[];
}

/** The locale is the language of the shopper. */
export function wordsOf(text: string, locale: Locale): TextWords {
  // A text of signs only goes to the engine as it is. It finds nothing, or a product with an emoji.
  const found = splitWords(clean(text)) ?? [text];
  const words = found.map((word, place) => ({ word, place, isLast: place === found.length - 1 }));
  const { smallWords } = languageOf(locale);
  const isSmall = ({ word }: SearchWord) => smallWords.has(word.toLowerCase());
  if (words.every(isSmall)) return { needed: words, small: [] };
  const small = new Set(words.filter(isSmall).map(({ word }) => word.toLowerCase()));
  return { needed: words.filter((word) => !isSmall(word)), small: [...small] };
}

/**
 * An error in a number or a code gives a different product, and a short word has too many similar
 * ones. The memory that the engine needs grows with the length, and 200 letters can use all of it.
 */
export const canHaveError = (word: string) =>
  word.length >= 4 && word.length <= 30 && !/\p{N}/u.test(word);
