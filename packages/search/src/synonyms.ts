import type { Locale } from "@primrow/core";
import { isEnglish, keysOf, type SearchWord, withoutHyphens, wordsOf } from "./words.ts";

/** A search for one of the texts in `from` also finds what a search for each text in `to` finds. */
export interface Synonym {
  from: string[];
  to: string[];
}

/** Some words of the shopper, and other texts that mean the same. */
export interface Phrase {
  words: SearchWord[];
  /** The words of each other text. A product must have all words of one text. */
  synonyms: SearchWord[][];
}

export interface Synonyms {
  /** Divides the words of a search. The longest text with a synonym counts, from left to right. */
  split(words: SearchWord[], locale: Locale): Phrase[];
}

/**
 * The engine accepts a limited number of parts in one search. A word with a hyphen has two, because
 * the engine also searches for it without the hyphen.
 */
const MAX_PARTS = 40;
const countParts = (words: SearchWord[]) =>
  words.reduce((sum, { word }) => sum + (withoutHyphens(word) === word ? 1 : 2), 0);

/** Takes the first synonym of each phrase, then the second one, until the limit. */
function limitParts(phrases: Phrase[]): Phrase[] {
  const longest = Math.max(0, ...phrases.map(({ synonyms }) => synonyms.length));
  const limited = phrases.map((phrase): Phrase => ({ ...phrase, synonyms: [] }));
  let left = MAX_PARTS;
  for (let place = 0; place < longest; place++) {
    for (const [index, { synonyms }] of phrases.entries()) {
      const words = synonyms[place];
      if (!words) continue;
      left -= countParts(words);
      if (left < 0) return limited;
      limited[index]?.synonyms.push(words);
    }
  }
  return limited;
}

/** The words that a product needs for this text. */
const neededIn = (text: string, locale: Locale) =>
  wordsOf(text, locale).needed.map(({ word }) => ({ word, isLast: false }));
const keyOf = (words: SearchWord[], locale: Locale) =>
  keysOf(
    words.map(({ word }) => word),
    locale,
  ).join(" ");

type Table = Map<string, Map<string, SearchWord[]>>;

function toTable(all: readonly Synonym[], locale: Locale): Table {
  const table: Table = new Map();
  const read = (text: string) => {
    const words = neededIn(text, locale);
    return { key: keyOf(words, locale), words };
  };
  for (const { from, to } of all) {
    // A key needs some time, and each text is in many pairs.
    const others = to.map(read);
    for (const { key } of from === to ? others : from.map(read)) {
      const own = table.get(key) ?? new Map<string, SearchWord[]>();
      table.set(key, own);
      for (const { key: other, words } of others) if (other !== key) own.set(other, words);
    }
  }
  return table;
}

export function createSynonyms(all: readonly Synonym[]): Synonyms {
  // English has rules for its plural and its small words. All other languages have no rules.
  const [english, others] = [toTable(all, "en"), toTable(all, "")];
  const longest = Math.max(
    0,
    ...[english, others].flatMap((table) => [...table.keys()].map((key) => key.split(" ").length)),
  );

  return {
    split(words, locale) {
      const table = isEnglish(locale) ? english : others;
      const phrases: Phrase[] = [];
      for (let start = 0; start < words.length; ) {
        let length = Math.min(longest, words.length - start);
        while (length > 1 && !table.has(keyOf(words.slice(start, start + length), locale)))
          length--;
        const own = words.slice(start, start + Math.max(length, 1));
        phrases.push({
          words: own,
          synonyms: [...(table.get(keyOf(own, locale))?.values() ?? [])],
        });
        start += own.length;
      }
      return limitParts(phrases);
    },
  };
}
