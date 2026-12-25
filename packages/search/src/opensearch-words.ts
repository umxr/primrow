import type { API } from "@opensearch-project/opensearch";
import type { Locale } from "@primrow/core";
import { TEXT_FIELDS, type TextField } from "./document.ts";
import type { Synonyms } from "./synonyms.ts";
import {
  canHaveError,
  ENGLISH,
  IRREGULAR_WORDS,
  isEnglish,
  joinNumber,
  LETTERS,
  type NeededWord,
  NUMBER,
  type SearchWord,
  splitNumber,
  typeKeysIn,
  withoutHyphens,
} from "./words.ts";

export type Query = API.Search_RequestBody["query"] & {};
type TextQuery = Query["multi_match"] & {};
type Analysis = (API.Indices_Create_RequestBody["settings"] & {})["analysis"] & {};
type Templates = (API.Indices_Create_RequestBody["mappings"] & {})["dynamic_templates"] & {};

/**
 * The best field of a word counts. The number of the title is so high that a word in a long title is
 * worth more than the same word many times in a description.
 */
const WEIGHTS: Record<TextField, number> = { title: 8, attributes: 2, skus: 2, description: 1 };
/** More than all words of a search can get from their fields. */
const EXACT_WORD = 1000;

/** The longest start of a word in the index. A longer one finds the words with the same start. */
const MAX_START = 20;
const ALL_LANGUAGES = ["lowercase_all", "asciifolding"];

export const ANALYSIS: Analysis = {
  filter: {
    // For Greek, it also removes the accents. The other letters are the same as without a language.
    lowercase_all: { type: "lowercase", language: "greek" },
    possessive: { type: "stemmer", language: "possessive_english" },
    irregular: { type: "stemmer_override", rules: IRREGULAR_WORDS },
    // The other English stemmers make one word of "dress" and "dressing", or do not know "boots".
    plural: { type: "stemmer", language: "plural_english" },
    // The stemmer makes "hoody" of "hoodies", but does not change "hoodie".
    singular_ie: { type: "pattern_replace", pattern: "(..)ie$", replacement: "$1y" },
    // Adds "16kg" for "16 kg", so that the autocomplete finds it for "16k".
    pairs: { type: "shingle", token_separator: "|" },
    joined_number: {
      type: "pattern_replace",
      pattern: `^(?:(${NUMBER})\\|(${LETTERS})|(${LETTERS})\\|(${NUMBER}))$`,
      replacement: "$1$2$3$4",
    },
    other_pair: { type: "pattern_replace", pattern: "^.*\\|.*$", replacement: "" },
    not_empty: { type: "length", min: 1 },
    starts: { type: "edge_ngram", min_gram: 1, max_gram: MAX_START },
    longest_start: { type: "truncate", length: MAX_START },
  },
  analyzer: {
    words: { type: "custom", tokenizer: "standard", filter: ALL_LANGUAGES },
    english: {
      type: "custom",
      tokenizer: "standard",
      filter: ["possessive", ...ALL_LANGUAGES, "irregular", "plural", "singular_ie"],
    },
    starts: {
      type: "custom",
      tokenizer: "standard",
      filter: [...ALL_LANGUAGES, "pairs", "joined_number", "other_pair", "not_empty", "starts"],
    },
    start: { type: "custom", tokenizer: "standard", filter: [...ALL_LANGUAGES, "longest_start"] },
  },
};

/** A description has almost each start of a word, and would make its index much larger. */
const START_FIELDS: TextField[] = TEXT_FIELDS.filter((field) => field !== "description");
const STARTS = {
  type: "text",
  analyzer: "starts",
  search_analyzer: "start",
  index_options: "docs",
  norms: false,
} as const;

/** The engine makes a field for each locale when the first product has it. The first match counts. */
export function textTemplates(defaultLocale: Locale): Templates {
  const english = isEnglish(defaultLocale) ? `(default|${ENGLISH})` : ENGLISH;
  return TEXT_FIELDS.flatMap((field) =>
    Object.entries({ english, words: ".*" }).map(([analyzer, locale]) => ({
      [`${field}_${analyzer}`]: {
        match_mapping_type: "string",
        match_pattern: "regex",
        path_match: `(?i)text\\.${field}\\.${locale}`,
        mapping: {
          type: "text",
          analyzer,
          ...(START_FIELDS.includes(field) && { fields: { starts: STARTS } }),
        },
      },
    })),
  );
}

/** The type `cross_fields` gives a word the same importance in each field, so that only the weights count. */
const find = (query: string, fields: string[]): Query => ({
  multi_match: { query, type: "cross_fields", operator: "and", fields },
});
const anyOf = (queries: Query[], boost = 1): Query => ({ dis_max: { queries, boost } });
/** Each word that the last part can become is a part of the search for the engine. */
const startOfPhrase = (query: string, fields: string[]): Query => ({
  multi_match: { query, type: "phrase_prefix", max_expansions: 10, fields },
});

/** The fields that can have a similar word. A similar code is a different product. */
const SIMILAR_FIELDS = TEXT_FIELDS.filter((field) => field !== "skus");
/**
 * The time and the memory of the engine grow with the bytes that it compares with all words of its
 * index, and with the parts of a phrase. Without these limits, the long texts of one shopper make
 * all other shoppers wait. An English letter has 1 byte, a Russian one 2 and a Japanese one 3.
 */
const MAX_SIMILAR_BYTES = 60;
const MAX_PHRASE_BYTES = 40;
/**
 * The value of "iphone15" for "iphone 15". The engine gives much to a rare word, and this word counts
 * for both words of the shopper. With the full value, a cable for the "iPhone15" comes first.
 */
const JOINED_WORD = 1 / 3;
/** The value of a number and its unit that are together. A pack of 10 is not a rope of 10 mm. */
const TOGETHER = WEIGHTS.title;
/** The first pairs of a text can also be one word, such as "16kg" for "16 kg". */
const MAX_JOINED_PAIRS = 5;
/**
 * The engine refuses a search with more than 1024 parts. Each similar word is one part for each
 * field. The other parts are for the exact words.
 */
const MAX_SIMILAR_PARTS = 700;
/**
 * The engine needs 4 times as long to find the words with two errors. A longer text does not need
 * them, because its other words also find the product.
 */
export const MAX_WORDS_WITH_TWO_ERRORS = 3;
/** The engine itself does not use more similar words than this. */
const MAX_SIMILAR_WORDS = 50;

/** The forms of a word that can be similar to a word of a product. */
function formsOf(word: string): TextQuery[] {
  if (!canHaveError(word)) return [];
  const joined = withoutHyphens(word);
  const forms = [...new Set([joined, word])].map((query) => ({ query }));
  // The rules of English make "dre" of "dres". This analyzer has no such rules.
  return /(s|ie)$/i.test(word) ? [...forms, { query: joined, analyzer: "standard" }] : forms;
}

const bytesOf = ({ query }: TextQuery) => Buffer.byteLength(query);

/** Leaves out each query that goes above the limit. */
function limitBytes(queriesOfWords: TextQuery[][], limit: number): TextQuery[][] {
  let rest = limit;
  return queriesOfWords.map((queries) =>
    queries.filter((query) => {
      if (bytesOf(query) > rest) return false;
      rest -= bytesOf(query);
      return true;
    }),
  );
}

/** Gives the joined words that a product can have in the place of each word. */
function joinedWords(words: SearchWord[]): SearchWord[][] {
  const joined = words.map((): SearchWord[] => []);
  let left = MAX_JOINED_PAIRS;
  for (const [index, { word, isLast }] of words.entries()) {
    const both = left > 0 && index > 0 && joinNumber(words[index - 1]?.word ?? "", word);
    if (!both) continue;
    left--;
    for (const place of [index - 1, index]) joined[place]?.push({ word: both, isLast });
  }
  return joined;
}

/** Gives one query for each word. A product must have each word in one or more fields. */
export function wordQueries(
  words: SearchWord[],
  locales: Locale[],
  { isIncomplete = false, withErrors = false, withBothSpellings = false } = {},
): Query[] {
  const inFields = (fields: readonly TextField[], part = "") =>
    fields.flatMap((field) =>
      locales.map((locale) => `text.${field}.${locale}${part}^${WEIGHTS[field]}`),
    );
  const [all, starts, similar] = [
    inFields(TEXT_FIELDS),
    inFields(START_FIELDS, ".starts"),
    inFields(SIMILAR_FIELDS),
  ];

  // The parts of a code must be together, because a different code can have the same parts.
  const phrases = limitBytes(
    words.map(({ word }) => {
      if (withoutHyphens(word) !== word) return [{ query: word }];
      const parts = withBothSpellings ? splitNumber(word) : undefined;
      return parts ? [{ query: parts }] : [];
    }),
    MAX_PHRASE_BYTES,
  );
  const joinedOf = withBothSpellings ? joinedWords(words) : [];
  const exactQueries = words.map((own, index): Query[] => {
    const findWord = ({ word, isLast }: SearchWord): Query[] => {
      const joined = withoutHyphens(word);
      return [find(joined, all), ...(isIncomplete && isLast ? [find(joined, starts)] : [])];
    };
    const otherWords = (joinedOf[index] ?? []).flatMap(findWord);
    // The index has the start "16k" for "16 kg", but it has no such start for a word with a hyphen.
    const isStart = isIncomplete && own.isLast && withoutHyphens(own.word) !== own.word;
    return [
      ...findWord(own),
      ...(otherWords.length > 0 ? [anyOf(otherWords, JOINED_WORD)] : []),
      ...(phrases[index] ?? []).flatMap(({ query }): Query[] => [
        { multi_match: { query, type: "phrase", fields: all } },
        ...(isStart ? [startOfPhrase(query, inFields(START_FIELDS))] : []),
      ]),
    ];
  });
  if (!withErrors) return exactQueries.map((queries) => anyOf(queries));

  const similarForms = limitBytes(
    words.map(({ word }) => formsOf(word)),
    MAX_SIMILAR_BYTES,
  );
  const bytes = similarForms.flat().reduce((sum, query) => sum + bytesOf(query), 0);
  // A part of a word that has fewer than 4 letters has no similar words.
  const share = Math.floor(MAX_SIMILAR_PARTS / (Math.ceil(bytes / 4) * similar.length));
  const max_expansions = Math.min(share, MAX_SIMILAR_WORDS);
  const fuzziness = words.length > MAX_WORDS_WITH_TWO_ERRORS ? "AUTO:4,99" : "AUTO:4,8";
  return exactQueries.map((exact, index) => {
    const forms = similarForms[index] ?? [];
    if (forms.length === 0) return anyOf(exact);
    // The engine counts a swap of two letters as one error.
    const errors: Partial<TextQuery> = { operator: "and", fuzziness, max_expansions };
    const findSimilar = (form: TextQuery): Query => ({
      multi_match: { ...form, ...errors, fields: similar },
    });
    return {
      bool: {
        should: [
          { constant_score: { filter: anyOf(exact), boost: EXACT_WORD } },
          anyOf([...exact, ...forms.map(findSimilar)]),
        ],
      },
    };
  });
}

/**
 * The value for each word of the type. It is large, so that a type is more important than a short
 * title. It is the same for a rare type. If not, "table lamp" gives the tables first in a store with
 * few tables.
 */
const TYPE = 3 * WEIGHTS.title;
/** With all similar types, an autocomplete needs three times as long. */
const MAX_SIMILAR_TYPES = 3;
/** The engine needs much time to find similar types for each group of words of a longer text. */
const MAX_WORDS_WITH_SIMILAR_TYPE = 2;

/** Gives more to a product whose type is in the search, such as "Boots" for "winter boots". */
export function typeQueries(
  words: NeededWord[],
  locale: Locale,
  locales: Locale[],
  { withErrors }: { withErrors: boolean },
): Query[] {
  const canBeSimilar = withErrors && words.length <= MAX_WORDS_WITH_SIMILAR_TYPE;
  const queries = [...typeKeysIn(words, locale)].flatMap(([value, boost]) =>
    locales.map((name): Query => {
      const field = `types.${name}`;
      if (!canBeSimilar || !canHaveError(value)) return { term: { [field]: { value, boost } } };
      const max_expansions = MAX_SIMILAR_TYPES;
      const filter = { fuzzy: { [field]: { value, fuzziness: "AUTO:4,8", max_expansions } } };
      // Without this, the engine gives more to a rare type.
      return { constant_score: { filter, boost } };
    }),
  );
  return queries.length > 0 ? [{ dis_max: { queries, boost: TYPE } }] : [];
}

/** Gives more to a product that has the number and its unit together, in one of the two spellings. */
export function numberQueries(words: SearchWord[], locales: Locale[]): Query[] {
  const fields = TEXT_FIELDS.flatMap((field) => locales.map((name) => `text.${field}.${name}`));
  const pairs = words.flatMap(({ word }, index) => {
    const before = words[index - 1]?.word ?? "";
    const joined = joinNumber(before, word);
    return joined ? [[`${before} ${word}`, joined]] : [];
  });
  return pairs.slice(0, MAX_JOINED_PAIRS).map((spellings) => ({
    constant_score: {
      filter: anyOf(spellings.map((query) => ({ multi_match: { query, type: "phrase", fields } }))),
      boost: TOGETHER,
    },
  }));
}

/**
 * The words of the shopper are worth more, so that a title with them comes before a title with a
 * synonym. A title with a synonym comes before a description with the words of the shopper.
 */
const SYNONYM = 1 / 3;

/** Gives one query for each word, or for some words together that have a synonym. */
export function phraseQueries(
  words: SearchWord[],
  locale: Locale,
  locales: Locale[],
  synonyms: Synonyms | undefined,
  options: { isIncomplete?: boolean; withErrors: boolean },
): Query[] {
  // With both spellings of the synonyms, the engine refuses a long search.
  const own = wordQueries(words, locales, { ...options, withBothSpellings: true });
  if (!synonyms) return own;
  let start = 0;
  return synonyms.split(words, locale).flatMap((phrase): Query[] => {
    const { length } = phrase.words;
    const queries = own.slice(start, start + length);
    start += length;
    if (phrase.synonyms.length === 0) return queries;
    const others = phrase.synonyms.map((other): Query => {
      const must = wordQueries(other, locales);
      // A text with more words has a higher score for the same place in a product.
      const byPlace: Query = { bool: { must, boost: (SYNONYM * length) / other.length } };
      if (!options.withErrors) return byPlace;
      const isThere = {
        constant_score: { filter: { bool: { must } }, boost: EXACT_WORD * length },
      };
      return { bool: { must: [isThere, byPlace] } };
    });
    return [anyOf([{ bool: { must: queries } }, ...others])];
  });
}
