import { expect, it } from "vitest";
import { createSynonyms, type Synonym } from "./synonyms.ts";
import { wordsOf } from "./words.ts";

/** Shows each part of the text, and its synonyms after "=". */
function split(all: Synonym[], text: string, locale = "en") {
  const join = (words: { word: string }[]) => words.map(({ word }) => word).join(" ");
  return createSynonyms(all)
    .split(wordsOf(text, locale).needed, locale)
    .map(({ words, synonyms }) => [join(words), ...synonyms.map(join)].join("="));
}
const both = (...texts: string[]): Synonym => ({ from: texts, to: texts });

it("uses the longest text, from left to right", () => {
  const all = [both("tank top", "vest"), both("top", "shirt"), both("top hat", "cylinder")];
  expect(split(all, "red tank top hat")).toEqual(["red", "tank top=vest", "hat"]);
  expect(split(all, "top hat top")).toEqual(["top hat=cylinder", "top=shirt"]);
  expect(split(all, "top tank")).toEqual(["top=shirt", "tank"]);
  expect(split([], "tank top")).toEqual(["tank", "top"]);
});

it("collects the synonyms of a word one time, without the word", () => {
  const all = [both("sofa", "Sofas", "couch"), { from: ["SOFA"], to: ["Couches", "settee"] }];
  expect(split(all, "sofas")).toEqual(["sofas=Couches=settee"]);
  expect(split(all, "settee")).toEqual(["settee"]);
});

it("knows the small words and the plural only in English", () => {
  const all = [both("shoes for running", "trainer")];
  expect(split(all, "running shoe")).toEqual(["running", "shoe"]);
  expect(split(all, "shoe running")).toEqual(["shoe running=trainer"]);
  expect(split(all, "trainers")).toEqual(["trainers=shoes running"]);
  expect(split(all, "trainers", "fr")).toEqual(["trainers"]);
  expect(split(all, "shoes for running", "fr")).toEqual(["shoes for running=trainer"]);
  expect(split([both("靴", "ブーツ")], "赤い靴", "ja")).toEqual(["赤", "い", "靴=ブーツ"]);
});

it("limits the words of all synonyms in one search, and shares them between the words", () => {
  const names = Array.from({ length: 10 }, (_, index) => `n${index} b c d e`);
  const found = split([{ from: ["x", "y"], to: names }], "x y");
  const first = names.slice(0, 4).join("=");
  expect(found).toEqual([`x=${first}`, `y=${first}`]);
});

it("counts a word with a hyphen two times, because the engine searches for both of its forms", () => {
  const names = Array.from({ length: 10 }, (_, index) => `n${index}-shirt`);
  const from = ["w", "x", "y", "z"];
  const first = names.slice(0, 5).join("=");
  expect(split([{ from, to: names }], "w x y z")).toEqual(from.map((word) => `${word}=${first}`));
});
