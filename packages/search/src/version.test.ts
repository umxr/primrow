import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { DOCUMENT_VERSION } from "./document.ts";
import { LANGUAGES_WITH_RULES } from "./languages.ts";
import { ANALYSIS } from "./opensearch-words.ts";

it("has a new version with each change of the word rules", () => {
  // The keys of the types leave out the small words.
  const smallWords = LANGUAGES_WITH_RULES.map(({ smallWords }) => [...smallWords]);
  const text = JSON.stringify([ANALYSIS, smallWords]);
  const rules = createHash("sha256").update(text).digest("hex").slice(0, 12);
  // A live store keeps its old index until the version changes. So change both values together.
  expect({ version: DOCUMENT_VERSION, rules }).toEqual({ version: 10, rules: "253ca1bbb57b" });
});
