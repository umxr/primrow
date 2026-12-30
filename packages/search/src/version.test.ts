import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { DOCUMENT_VERSION } from "./document.ts";
import { ANALYSIS } from "./opensearch-words.ts";

it("has a new version with each change of the word rules", () => {
  const rules = createHash("sha256").update(JSON.stringify(ANALYSIS)).digest("hex").slice(0, 12);
  // A live store keeps its old index until the version changes. So change both values together.
  expect({ version: DOCUMENT_VERSION, rules }).toEqual({ version: 10, rules: "27157bef6a88" });
});
