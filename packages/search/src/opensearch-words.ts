import type { API } from "@opensearch-project/opensearch";
import type { Locale } from "@primrow/core";
import { TEXT_FIELDS, type TextField } from "./document.ts";
import { ENGLISH } from "./english.ts";
import { COMPOUND, GERMAN, LONG_ENDING, PLURAL_S, STAR } from "./german.ts";
import { LANGUAGES_WITH_RULES, languageOf, localesOfLanguage } from "./languages.ts";
import type { Synonyms } from "./synonyms.ts";
import {
  canHaveError,
  isNumberThenWord,
  joinCompound,
  joinNumber,
  type NeededWord,
  numberThenWord,
  type SearchWord,
  splitCompound,
  splitNumber,
  typeKeysIn,
  typeMarkOf,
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
/** Less than a full word, but more than a word with a typing error. */
const START_OF_WORD = EXACT_WORD / 2;

/** The longest start of a word in the index. A longer one finds the words with the same start. */
const MAX_START = 20;
const ALL_LANGUAGES = ["lowercase_all", "asciifolding"];
const GERMAN_LETTERS = [...ALL_LANGUAGES, "german_letters"];
const GERMAN_FORMS = [
  "german_plural_s",
  "german_star",
  "german_ending",
  "german_irregular",
  "german_light",
];
/** The start of a number and its unit, such as "16k" for "16 kg". */
const PAIR_STARTS = ["pairs", "joined_number", "not_empty", "starts"];

export const ANALYSIS: Analysis = {
  filter: {
    // For Greek, it also removes the accents. The other letters are the same as without a language.
    lowercase_all: { type: "lowercase", language: "greek" },
    possessive: { type: "stemmer", language: "possessive_english" },
    irregular: { type: "stemmer_override", rules: ENGLISH.irregularWords },
    // The other English stemmers make one word of "dress" and "dressing", or do not know "boots".
    plural: { type: "stemmer", language: "plural_english" },
    // The stemmer makes "hoody" of "hoodies", but does not change "hoodie".
    singular_ie: { type: "pattern_replace", pattern: "(..)ie$", replacement: "$1y" },
    starts: { type: "edge_ngram", min_gram: 1, max_gram: MAX_START },
    // "16kg" for "16 kg", and an empty text for all other pairs of words.
    pairs: { type: "shingle", output_unigrams: false, token_separator: "|" },
    joined_number: {
      type: "pattern_replace",
      pattern: `^(?:${numberThenWord("\\|")}|.*)$`,
      replacement: "$1$2",
    },
    not_empty: { type: "length", min: 1 },
    longest_start: { type: "truncate", length: MAX_START },
    // "gurtel" for "gürtel" and "guertel". The types of the client do not have this filter.
    german_letters: { type: "german_normalization" as "lowercase" },
    german_head: { type: "pattern_replace", pattern: COMPOUND, replacement: "$2" },
    // "lederjacke" and also "jacke". Only the index has both, because a shopper with the full word
    // does not want each "Jacke".
    german_heads: { type: "multiplexer", filters: ["german_head"] },
    german_plural_s: { type: "pattern_replace", pattern: PLURAL_S, replacement: "$1" },
    german_star: { type: "pattern_replace", pattern: STAR, replacement: "$1e" },
    german_ending: { type: "pattern_replace", pattern: LONG_ENDING, replacement: "$1" },
    german_irregular: { type: "stemmer_override", rules: GERMAN.irregularWords },
    // The other German stemmers make different words of "Jacke" and "Jacken", or of "rot" and "roter".
    german_light: { type: "stemmer", language: "light_german" },
  },
  analyzer: {
    words: { type: "custom", tokenizer: "standard", filter: ALL_LANGUAGES },
    english: {
      type: "custom",
      tokenizer: "standard",
      filter: ["possessive", ...ALL_LANGUAGES, "irregular", "plural", "singular_ie"],
    },
    starts: { type: "custom", tokenizer: "standard", filter: [...ALL_LANGUAGES, "starts"] },
    number_starts: {
      type: "custom",
      tokenizer: "standard",
      filter: [...ALL_LANGUAGES, ...PAIR_STARTS],
    },
    start: { type: "custom", tokenizer: "standard", filter: [...ALL_LANGUAGES, "longest_start"] },
    german: {
      type: "custom",
      tokenizer: "standard",
      filter: [...GERMAN_LETTERS, "german_heads", ...GERMAN_FORMS],
    },
    german_search: {
      type: "custom",
      tokenizer: "standard",
      filter: [...GERMAN_LETTERS, ...GERMAN_FORMS],
    },
    german_starts: {
      type: "custom",
      tokenizer: "standard",
      filter: [...GERMAN_LETTERS, "german_heads", "starts"],
    },
    german_number_starts: {
      type: "custom",
      tokenizer: "standard",
      filter: [...GERMAN_LETTERS, ...PAIR_STARTS],
    },
    german_start: {
      type: "custom",
      tokenizer: "standard",
      filter: [...GERMAN_LETTERS, "longest_start"],
    },
  },
};

/** A description has almost each start of a word, and would make its index much larger. */
const START_FIELDS: TextField[] = TEXT_FIELDS.filter((field) => field !== "description");
const toStarts = (prefix: string) => {
  const settings = {
    type: "text",
    search_analyzer: `${prefix}start`,
    index_options: "docs",
    norms: false,
  } as const;
  return {
    starts: { ...settings, analyzer: `${prefix}starts` },
    /** The autocomplete finds "16 kg" here for "16k". */
    number_starts: { ...settings, analyzer: `${prefix}number_starts` },
  };
};
const [STARTS, GERMAN_STARTS] = [toStarts(""), toStarts("german_")];
/**
 * The part of the weight that such a word gets. It is almost nothing, so that the word itself is
 * worth more. The other words of the text have their usual value.
 */
const NUMBER_START = 1 / 1000;

/** The engine makes a field for each locale when the first product has it. The first match counts. */
export function textTemplates(defaultLocale: Locale): Templates {
  const own = languageOf(defaultLocale);
  const analyzers = LANGUAGES_WITH_RULES.map((language) => {
    const locales = localesOfLanguage(language);
    return { analyzer: language.name, locale: language === own ? `(default|${locales})` : locales };
  });
  return TEXT_FIELDS.flatMap((field) =>
    [...analyzers, { analyzer: "words", locale: ".*" }].map(({ analyzer, locale }) => ({
      [`${field}_${analyzer}`]: {
        match_mapping_type: "string",
        match_pattern: "regex",
        path_match: `(?i)text\\.${field}\\.${locale}`,
        mapping: {
          type: "text",
          analyzer,
          ...(analyzer === GERMAN.name && { search_analyzer: "german_search" }),
          ...(START_FIELDS.includes(field) && {
            fields: analyzer === GERMAN.name ? GERMAN_STARTS : STARTS,
          }),
        },
      },
    })),
  );
}

/** The type `cross_fields` gives a word the same importance in each field, so that only the weights count. */
const find = (query: string, fields: string[]): Query => ({
  multi_match: { query, type: "cross_fields", operator: "and", fields },
});
const anyOf = (queries: Query[]): Query => ({ dis_max: { queries } });
/**
 * Without `constant_score`, the engine gives much to a rare number. The engine cuts some words, such
 * as "5กก" in Thai, and a product with only the "5" is not correct.
 */
const findNumberStart = (query: string, locales: string[]): Query[] =>
  START_FIELDS.map((field) => ({
    constant_score: {
      filter: anyOf(
        locales.map((locale) => ({
          match: { [`text.${field}.${locale}.number_starts`]: { query, operator: "and" } },
        })),
      ),
      boost: WEIGHTS[field] * NUMBER_START,
    },
  }));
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
 * The first pairs of a text can also be one word, such as "16kg" for "16 kg". The limit is the same
 * for the compound words that can also be two words.
 */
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

/** The products of these queries keep their order, and come before all products with less. */
const raise = (queries: Query[], boost: number): Query => ({
  bool: { must: [{ constant_score: { filter: anyOf(queries), boost } }, anyOf(queries)] },
});

/** The start of a word is worth so little that it never changes the order of the full words. */
const weaken = (queries: Query[]): Query => ({ bool: { must: [anyOf(queries)], boost: 1e-6 } });

/**
 * The place of a product that has only the start of the last word:
 * - `mixed`: a start in a title can come before the full word in a description.
 * - `after`: after all products with the full word.
 * - `weak`: the other words of the product decide.
 */
export type StartOrder = "mixed" | "after" | "weak";

/** Gives the joined words that a product can have in the place of each word. */
function joinedWords(words: SearchWord[], locale: Locale): SearchWord[][] {
  const joined = words.map((): SearchWord[] => []);
  let left = MAX_JOINED_PAIRS;
  for (const [index, { word, isLast }] of words.entries()) {
    const before = (left > 0 && words[index - 1]?.word) || undefined;
    const both = before && (joinNumber(before, word) ?? joinCompound(before, word, locale));
    if (!both) continue;
    left--;
    for (const place of [index - 1, index]) joined[place]?.push({ word: both, isLast });
  }
  return joined;
}

/** Less than the compound word itself, which has only one word. */
const TWO_WORDS = 1 / 4;

/**
 * Gives one query for each word. A product must have each word in one or more fields. With
 * `starts`, the start of the last word is sufficient. With the locale of the shopper, a product can
 * also have a different spelling, such as "16 kg" for "16kg".
 */
export function wordQueries(
  words: SearchWord[],
  locales: Locale[],
  {
    starts: order,
    withErrors = false,
    spellingsOf,
  }: { starts?: StartOrder; withErrors?: boolean; spellingsOf?: Locale } = {},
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
      const parts = spellingsOf === undefined ? undefined : splitNumber(word);
      return parts ? [{ query: parts }] : [];
    }),
    MAX_PHRASE_BYTES,
  );
  const joinedOf = spellingsOf === undefined ? [] : joinedWords(words, spellingsOf);
  /** Finds "Jacke aus Wolle" for "Wolljacke". */
  const findTwoWords = ({ word }: SearchWord, index: number): Query[] => {
    const isInLimit = spellingsOf !== undefined && index < MAX_JOINED_PAIRS;
    const parts = isInLimit ? splitCompound(word, spellingsOf) : undefined;
    if (!parts) return [];
    return [{ bool: { must: [find(parts.first, all), find(parts.head, all)], boost: TWO_WORDS } }];
  };
  const exactQueries = words.map((own, index): { full: Query[]; starts: Query[] } => {
    const forms = [own, ...(joinedOf[index] ?? [])];
    const parts = phrases[index] ?? [];
    const full: Query[] = [
      ...forms.map(({ word }) => find(withoutHyphens(word), all)),
      ...parts.map(({ query }): Query => ({ multi_match: { query, type: "phrase", fields: all } })),
      ...findTwoWords(own, index),
    ];
    const incomplete = forms.filter(({ isLast }) => isLast);
    if (!order || incomplete.length === 0) return { full, starts: [] };
    const joined = withoutHyphens(own.word);
    return {
      full,
      starts: [
        ...incomplete.map(({ word }) => find(withoutHyphens(word), starts)),
        ...(own.isLast
          ? [
              ...parts.map(({ query }) => startOfPhrase(query, inFields(START_FIELDS))),
              ...(isNumberThenWord(joined) ? findNumberStart(joined, locales) : []),
            ]
          : []),
      ],
    };
  });
  if (!withErrors) {
    return exactQueries.map(({ full, starts }, index) => {
      if (order === "mixed" || starts.length === 0) return anyOf([...full, ...starts]);
      // The word before the last one can also be a part of it, as in "16 kg", but it is complete.
      const isFirst = order === "after" && words[index]?.isLast;
      return anyOf(isFirst ? [raise(full, EXACT_WORD), ...starts] : [...full, weaken(starts)]);
    });
  }

  const similarForms = limitBytes(
    words.map(({ word }) => formsOf(word)),
    MAX_SIMILAR_BYTES,
  );
  const bytes = similarForms.flat().reduce((sum, query) => sum + bytesOf(query), 0);
  // A part of a word that has fewer than 4 letters has no similar words.
  const share = Math.floor(MAX_SIMILAR_PARTS / (Math.ceil(bytes / 4) * similar.length));
  const max_expansions = Math.min(share, MAX_SIMILAR_WORDS);
  const fuzziness = words.length > MAX_WORDS_WITH_TWO_ERRORS ? "AUTO:4,99" : "AUTO:4,8";
  return exactQueries.map(({ full, starts }, index) => {
    const exact = order === "mixed" ? [...full, ...starts] : full;
    const hasOwnLevel = order !== "mixed" && starts.length > 0;
    const forms = similarForms[index] ?? [];
    if (forms.length === 0 && !hasOwnLevel) return anyOf(exact);
    // The engine counts a swap of two letters as one error.
    const errors: Partial<TextQuery> = { operator: "and", fuzziness, max_expansions };
    const findSimilar = (form: TextQuery): Query => ({
      multi_match: { ...form, ...errors, fields: similar },
    });
    const query: Query = {
      bool: {
        should: [
          { constant_score: { filter: anyOf(exact), boost: EXACT_WORD } },
          anyOf([...exact, ...forms.map(findSimilar)]),
        ],
      },
    };
    return hasOwnLevel ? anyOf([query, raise(starts, START_OF_WORD)]) : query;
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
  const { length: mark } = typeMarkOf(locale);
  const canBeSimilar = withErrors && words.length <= MAX_WORDS_WITH_SIMILAR_TYPE;
  const queries = [...typeKeysIn(words, locale)].flatMap(([value, boost]) =>
    locales.map((name): Query => {
      const field = `types.${name}`;
      if (!canBeSimilar || !canHaveError(value.slice(mark)))
        return { term: { [field]: { value, boost } } };
      const max_expansions = MAX_SIMILAR_TYPES;
      // The engine also counts the letters of the mark, but the shopper did not write them.
      const errors = { fuzziness: `AUTO:${4 + mark},${8 + mark}`, prefix_length: mark };
      const filter = { fuzzy: { [field]: { value, ...errors, max_expansions } } };
      // Without this, the engine gives more to a rare type.
      return { constant_score: { filter, boost } };
    }),
  );
  return queries.length > 0 ? [{ dis_max: { queries, boost: TYPE } }] : [];
}

/**
 * The words of the shopper are worth more, so that a title with them comes before a title with a
 * synonym. A title with a synonym comes before a description with the words of the shopper.
 */
const SYNONYM = 1 / 3;

/**
 * Gives one query for each word, or for some words together that have a synonym. The start of the last
 * word is sufficient.
 */
export function phraseQueries(
  words: SearchWord[],
  locale: Locale,
  locales: Locale[],
  synonyms: Synonyms | undefined,
  options: { starts: StartOrder; withErrors: boolean },
): Query[] {
  // With both spellings of the synonyms, the engine refuses a long search.
  const own = wordQueries(words, locales, { ...options, spellingsOf: locale });
  if (!synonyms) return own;
  let start = 0;
  return synonyms.split(words, locale).flatMap((phrase): Query[] => {
    const { length } = phrase.words;
    const queries = own.slice(start, start + length);
    start += length;
    if (phrase.synonyms.length === 0) return queries;
    // A synonym is a full word, and comes before a product with only the start of the last word.
    const isFirst = options.starts === "after" && words[start - 1]?.isLast;
    const levels = options.withErrors ? length : isFirst ? 1 : 0;
    const others = phrase.synonyms.map((other): Query => {
      const must = wordQueries(other, locales);
      // A text with more words has a higher score for the same place in a product.
      const byPlace: Query = { bool: { must, boost: (SYNONYM * length) / other.length } };
      if (levels === 0) return byPlace;
      const isThere = {
        constant_score: { filter: { bool: { must } }, boost: EXACT_WORD * levels },
      };
      return { bool: { must: [isThere, byPlace] } };
    });
    return [anyOf([{ bool: { must: queries } }, ...others])];
  });
}
