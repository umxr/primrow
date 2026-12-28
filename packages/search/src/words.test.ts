import { describe, expect, it } from "vitest";
import { languageOf } from "./languages.ts";
import {
  canHaveError,
  joinNumber,
  splitNumber,
  textKey,
  toSearchable,
  typeKeysIn,
  typeKeysOf,
  wordsOf,
} from "./words.ts";

const read = (text: string, locale = "en") => wordsOf(text, locale).needed.map(({ word }) => word);

describe("the words of a search", () => {
  it.each([
    ["linen shirt", ["linen", "shirt"]],
    ["  “T-shirts”, black/white! ", ["T-shirts", "black", "white"]],
    ["men’s WX-48213-", ["men's", "WX-48213"]],
    ["linen,shirt;red size:9", ["linen", "shirt", "red", "size:9"]],
    ["1,000 ml 3.5mm", ["1,000", "ml", "3.5mm"]],
    // A product must not need a sign that the shopper can leave out.
    ["Shoes™ & ½ socks 🧦", ["Shoes", "socks"]],
    ["sno\u00adw cafe\u0301 \u200fred\u200e", ["snow", "café", "red"]],
    ["\u0301 \u0301red WX_1_", ["red", "WX_1_"]],
    ["NIKEスニーカー 赤い靴", ["NIKE", "スニーカー", "赤", "い", "靴"]],
    ["ผ้าไหม 한국어 हिन्दी", ["ผ้าไหม", "한국어", "हिन्दी"]],
  ])("%s", (text, expected) => {
    expect(read(text, "ja")).toEqual(expected);
  });

  it("keeps a text without a letter as it is", () => {
    for (const text of ["🧦", '"', "- -", "\0", "½", "\u0301"])
      expect(read(text), text).toEqual([text]);
  });

  it("leaves out the small words of English, but not all words", () => {
    expect(read("A jacket for the summer")).toEqual(["jacket", "summer"]);
    expect(read("to be or not to be")).toEqual(["not"]);
    expect(read("no show socks")).toEqual(["no", "show", "socks"]);
    expect(read("the and")).toEqual(["the", "and"]);
    expect(read("nouvel an", "fr")).toEqual(["nouvel", "an"]);
    expect(wordsOf("The hat for the An", "en").small).toEqual(["the", "for", "an"]);
    expect(wordsOf("the and", "en").small).toEqual([]);
  });

  it("knows if the last word can be incomplete", () => {
    const last = (text: string) =>
      wordsOf(text, "en")
        .needed.filter(({ isLast }) => isLast)
        .map(({ word }) => word);
    expect(last("linen shi")).toEqual(["shi"]);
    expect(last("linen for")).toEqual([]);
    expect(last("the")).toEqual(["the"]);
  });

  it("reads a very long word fast", () => {
    const start = performance.now();
    for (const part of ["a", "a-", "a.", "靴", " -"]) {
      const text = part.repeat(200_000);
      toSearchable(text);
      wordsOf(text, "en");
    }
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

it("gives a word with a hyphen also as one word", () => {
  expect(toSearchable("Cotton T-shirt, V‑neck")).toEqual([
    "Cotton T-shirt, V‑neck",
    "Tshirt",
    "Vneck",
  ]);
  expect(toSearchable("WX-48-213")).toEqual(["WX-48-213", "WX48213"]);
  expect(toSearchable("a - b -c")).toEqual(["a - b -c"]);
});

it("knows the locales of English", () => {
  const locales = ["en", "en-GB", "EN_us", "fr", "eng", "den", "default"];
  expect(locales.filter((locale) => languageOf(locale).name === "english")).toEqual([
    "en",
    "en-GB",
    "EN_us",
  ]);
});

it("accepts no error in a number, a code, or a short or very long word", () => {
  const long = "a".repeat(30);
  const words = ["boat", "t-shrit", long, `${long}a`, "red", "48213", "WX-48213", "iphone15"];
  expect(words.filter(canHaveError)).toEqual(["boat", "t-shrit", long]);
});

describe("the key of a text", () => {
  it.each([
    [
      "linen shirt",
      ["  LINEN   Shirt! ", "linen, shirt", "linen,shirt", "linén\u00ad shirt", "linen/shirt"],
    ],
    ["tshirt", ["T-Shirt", "t\u2011shirt", "TSHIRT"]],
    ["ete", ["Été", "e\u0301te"]],
    ["men's shirt", ["Men’s shirt", "men‘s shirt", "men＇s shirt"]],
    ["smorrebrod strasse", ["Smørrebrød STRAẞE", "smørrebrød straße"]],
    ["кофе", ["КОФЕ"]],
    ["🧦", [" 🧦 "]],
  ])("%s", (text, same) => {
    for (const each of same) expect(textKey(each, "fr"), each).toBe(textKey(text, "fr"));
  });

  it("is different for a different word", () => {
    const texts = [
      "shirt",
      "shirts",
      "red shirt",
      "shirt red",
      "1,000",
      "1 000",
      "",
      "🧦",
      "★",
      "की",
      "का",
      "мой",
      "мои",
      "ガ",
      "カ",
    ];
    expect(new Set(texts.map((text) => textKey(text, "fr"))).size).toBe(texts.length);
  });

  it("is equal for the singular and the plural of an English word", () => {
    const pairs =
      "shirt/shirts dress/dresses box/boxes watch/watches battery/batteries hoodie/hoodies " +
      "shoe/shoes potato/potatoes axe/axes bikini/bikinis cache/caches house/houses blouse/blouses " +
      "scarf/scarves woman/women lens/lenses toy/toys bra/bras man’s/men's t-shirt/tshirts";
    for (const pair of pairs.split(" ")) {
      const [one = "", many = ""] = pair.split("/");
      expect(textKey(many, "en-GB"), pair).toBe(textKey(one, "en"));
    }
    for (const pair of ["short/shorts", "good/goods", "dress/dressing", "bus/bu"]) {
      const [one = "", other = ""] = pair.split("/");
      expect(textKey(other, "en"), pair).not.toBe(textKey(one, "en"));
    }
  });
});

describe("a number with letters", () => {
  it.each([
    ["16kg", "16 kg"],
    ["SPF50", "SPF 50"],
    ["1.75l", "1.75 l"],
    ["1,000ml", "1,000 ml"],
    ["6м", "6 м"],
  ])("%s is also %s", (joined, divided) => {
    expect(splitNumber(joined)).toBe(divided);
    const [first = "", second = ""] = divided.split(" ");
    expect(joinNumber(first, second)).toBe(joined);
  });

  it("does not change a code, a number or a word", () => {
    for (const word of ["B07X9", "16:9", "16", "kg", "men's", "kg.5", "1.", "x".repeat(200)])
      expect(splitNumber(word), word).toBeUndefined();
    for (const [one, other] of [
      ["16", "9"],
      ["linen", "shirt"],
      ["1", "6kg"],
      ["16", "t-shirt"],
    ] as const)
      expect(joinNumber(one, other), `${one} ${other}`).toBeUndefined();
  });
});

describe("the type of a product in a search", () => {
  const typesIn = (text: string, locale = "en") => [
    ...typeKeysIn(wordsOf(text, locale).needed, locale).keys(),
  ];

  it("has one key for all spellings", () => {
    const keys = ["T-Shirts", "t shirt", "Tshirt"].map((type) => typeKeysOf(type)[0]);
    expect(keys).toEqual(["tshirt", "tshirt", "tshirt"]);
    // A shopper with a different language has no rules for the English plural.
    expect(typeKeysOf("Snowboards")).toEqual(["snowboard", "de:snowboard", "snowboards"]);
    expect(typeKeysOf("Röcke")).toEqual(["rocke", "de:rock"]);
  });

  it.each([
    ["Food and Drink", ["food and drink", "Food & Drinks"]],
    ["Vitamin A", ["vitamin a", "vitamins"]],
    ["Slip-On Shoes", ["slip on shoes", "slip-on shoe", "slipon shoes"]],
    ["For You", ["for you"]],
    ["Men's Long Sleeve T-Shirts", ["mens long sleeve t shirts", "men’s long sleeve tshirt"]],
  ])("finds %s", (type, texts) => {
    for (const text of texts)
      for (const locale of ["en", "en-GB"])
        expect(typesIn(text, locale), `${text} ${locale}`).toContainEqual(
          expect.toBeOneOf(typeKeysOf(type)),
        );
    expect(typesIn(type, "fr")).toContainEqual(expect.toBeOneOf(typeKeysOf(type)));
  });

  it("has the main word of the text", () => {
    expect(typesIn("winter boots")).toEqual(["winterboot", "boot"]);
    expect(typesIn("jeans", "fr")).toEqual(["jeans"]);
  });

  it.each([
    ["leather phone case", ["leatherphonecase", "phonecase", "case"]],
    ["bags for the gym", ["bag", "baggym"]],
    [
      "backpack with laptop compartment",
      ["backpack", "backpacklaptop", "backpacklaptopcompartment"],
    ],
    ["the winter boots", ["winterboot", "boot"]],
    // A size or a model is not the main word.
    ["snowboard 158cm", ["snowboard", "snowboard158cm"]],
    ["usb cable 2 m", ["usbcable2m", "cable2m", "2m", "m"]],
    ["501", ["501"]],
  ])("finds the main word of %s", (text, keys) => {
    expect(typesIn(text)).toEqual(keys);
  });

  it("is the full text in a language with a different order of the words", () => {
    // The boots are the main word of the French text, and the winter is the last one.
    expect(typesIn("bottes hiver", "fr")).toEqual(["botteshiver"]);
  });

  it("has a number of words", () => {
    const countsIn = (text: string) => [...typeKeysIn(wordsOf(text, "en").needed, "en").values()];
    expect(countsIn("winter boots")).toEqual([2, 1]);
    // The type has the words of the title "Slip on shoes polish", also the small one.
    expect(countsIn("slip on shoes")).toEqual([1, 3]);
    expect(countsIn("slip-on shoes")).toEqual([3, 1]);
  });

  it("is not in a long text", () => {
    const text = (length: number) => Array.from({ length }, (_, i) => `word${i}`).join(" ");
    expect(typesIn(text(8))).toHaveLength(5);
    expect(typesIn(text(9))).toEqual([]);
  });
});
