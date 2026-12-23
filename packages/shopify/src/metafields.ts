import type { Locale, Metafield } from "@primrow/core";

/** Shopify gives each value as text, and a list as the JSON of an array. */
type MetafieldType =
  | { type: "string"; read: (value: string) => string | string[] }
  | { type: "number"; read: (value: string) => number | number[] }
  | { type: "boolean"; read: (value: string) => boolean };

const text: MetafieldType = { type: "string", read: (value) => value };
const number: MetafieldType = { type: "number", read: Number };
const numbers: MetafieldType = {
  type: "number",
  read: (value) => (JSON.parse(value) as (string | number)[]).map(Number),
};
const toRating = (rating: { value: string }) => Number(rating.value);

/** The import leaves out each type that is not in this table. */
const TYPES = new Map<string, MetafieldType>([
  ["single_line_text_field", text],
  ["multi_line_text_field", text],
  ["id", text],
  ["list.single_line_text_field", { type: "string", read: (value) => JSON.parse(value) }],
  ["number_integer", number],
  ["number_decimal", number],
  ["list.number_integer", numbers],
  ["list.number_decimal", numbers],
  ["rating", { type: "number", read: (value) => toRating(JSON.parse(value)) }],
  ["list.rating", { type: "number", read: (value) => JSON.parse(value).map(toRating) }],
  ["boolean", { type: "boolean", read: (value) => value === "true" }],
]);

export const isImportable = (type: string) => TYPES.has(type);
/** Only a text can have translations. */
export const isTextType = (type: string) => TYPES.get(type)?.type === "string";

/** `texts` has the value for each locale. Gives undefined for a value that we cannot use. */
export function toMetafield(
  definitionType: string,
  locale: Locale,
  texts: Record<Locale, string>,
): Metafield | undefined {
  const value = texts[locale];
  const metafieldType = TYPES.get(definitionType);
  if (!value || !metafieldType) return undefined;
  try {
    switch (metafieldType.type) {
      case "string": {
        const { type, read } = metafieldType;
        if (Object.keys(texts).length === 1) return { type, value: read(value) };
        const translated = Object.entries(texts).map(([locale, text]) => [locale, read(text)]);
        return { type: "localizedText", value: Object.fromEntries(translated) };
      }
      case "number": {
        const { type, read } = metafieldType;
        const result = read(value);
        return [result].flat().every(Number.isFinite) ? { type, value: result } : undefined;
      }
      case "boolean":
        return { type: metafieldType.type, value: metafieldType.read(value) };
    }
  } catch {
    return undefined;
  }
}
