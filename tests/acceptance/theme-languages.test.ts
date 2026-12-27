// UMA-312: the texts of the theme extension, in the language of the shopper.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EXTENSION } from "./theme.ts";

const FOLDER = join(EXTENSION, "locales");
/** The first languages after English. Shopify uses English for a language without a file. */
const LANGUAGES = ["da", "de", "es", "fr", "it", "nl", "pt-BR", "pt-PT", "sv"];

type Texts = { [name: string]: string | Texts };
/** The place of each text, such as "card.from". */
const listTexts = (texts: Texts, place = ""): [string, string][] =>
  Object.entries(texts).flatMap(([name, text]) =>
    typeof text === "string" ? [[place + name, text]] : listTexts(text, `${place}${name}.`),
  );
const read = async (file: string) =>
  new Map(listTexts(JSON.parse(await readFile(join(FOLDER, file), "utf8"))));
/** Shopify puts a value there, such as the number of products. */
const values = (text = "") => text.match(/\{\{.*?\}\}/g) ?? [];

it("has each text in each language", async () => {
  const english = await read("en.default.json");
  expect(english.size).toBeGreaterThan(20);
  // A person can add a language, and this test then examines it too.
  const files = (await readdir(FOLDER)).filter(
    (file) => file.endsWith(".json") && file !== "en.default.json",
  );
  expect(files).toEqual(expect.arrayContaining(LANGUAGES.map((language) => `${language}.json`)));
  for (const file of files) {
    const texts = await read(file);
    expect([...texts.keys()], file).toEqual([...english.keys()]);
    for (const [name, text] of texts) {
      expect(text.trim(), `${file} ${name}`).toBe(text);
      expect(text, `${file} ${name}`).not.toBe("");
      expect(values(text), `${file} ${name}`).toEqual(values(english.get(name)));
    }
    // A sentence that is equal in two languages has no translation. The English text tells what a
    // sentence is, because Chinese has no spaces.
    const long = [...texts].filter(([name]) => {
      const text = english.get(name);
      return text?.includes(" ") && values(text).length === 0;
    });
    expect(long.length, file).toBeGreaterThan(5);
    for (const [name, text] of long) expect(text, `${file} ${name}`).not.toBe(english.get(name));
  }
});
