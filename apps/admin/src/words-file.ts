import { parseCsv, withoutProtection, writeCsv } from "./csv.ts";
import { BETWEEN_TEXTS, type Redirect, type Synonym, toTexts } from "./rules.ts";

/** How a list of the store looks in a table. */
export interface FileFormat<T> {
  list: "synonyms" | "redirects";
  /** The names in the first row. */
  columns: [string, string];
  examples: [string, string][];
  toEntry: (first: string, second: string) => T;
  toCells: (one: T) => [string, string];
}

/** A program can save a comma in a text. In a cell it would make two texts, and a space is equal. */
const toCell = (texts: string[]) =>
  texts.map((text) => text.split(BETWEEN_TEXTS).join(" ").trim()).join(", ");

export const SYNONYMS: FileFormat<Synonym> = {
  list: "synonyms",
  columns: ["Search texts", "Also finds"],
  examples: [
    ["sofa, couch", ""],
    ["laptop", "notebook, portable computer"],
  ],
  toEntry: (first, second) =>
    second ? { from: toTexts(first), to: toTexts(second) } : { words: toTexts(first) },
  toCells: (one) => ("words" in one ? [toCell(one.words), ""] : [toCell(one.from), toCell(one.to)]),
};
export const REDIRECTS: FileFormat<Redirect> = {
  list: "redirects",
  columns: ["Search texts", "Page"],
  examples: [
    ["delivery, shipping costs", "/pages/delivery"],
    ["returns", "https://help.example.com/returns"],
  ],
  toEntry: (first, second) => ({ queries: toTexts(first), url: second }),
  toCells: ({ queries, url }) => [toCell(queries), url],
};

/** One row of the table, with its number in Excel. */
export type FileRow<T> = { row: number } & ({ entry: T } | { error: string });

function decode(bytes: ArrayBuffer) {
  try {
    // Also removes the byte order mark.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(
      "The page cannot read this file. Save the table as a CSV file in UTF-8, so that no letter breaks. In Excel, select the type “CSV UTF-8”.",
    );
  }
}

const isSameName = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/** Throws an error with a text for the person when no row is usable. */
export function readRows<T>(bytes: ArrayBuffer, { columns, toEntry }: FileFormat<T>): FileRow<T>[] {
  const text = decode(bytes);
  // Excel writes a semicolon in the countries that write 1,5. The names contain no such sign.
  const separator = /^.*/.exec(text)?.[0].includes(";") ? ";" : ",";
  const [head = [], ...rows] = parseCsv(text, separator).map((cells) =>
    cells.map((cell) => cell.trim()),
  );
  const names = columns.map((name) => `“${name}”`).join(" and ");
  const [first = -1, second = -1] = columns.map((name) =>
    head.findIndex((cell) => isSameName(cell, name)),
  );
  if (first < 0 || second < 0) {
    throw new Error(`The first row of the table must have these two names: ${names}.`);
  }
  const unknown = head.find((cell) => cell && !columns.some((name) => isSameName(cell, name)));
  if (unknown) throw new Error(`Remove the column “${unknown}”. The table can have only ${names}.`);

  const found = rows.flatMap((cells, place): FileRow<T>[] => {
    const row = place + 2;
    if (!cells.some(Boolean)) return [];
    if (cells.some((cell, column) => cell && !head[column])) {
      const error =
        "The row has more cells than the first row. When a cell contains a comma, put the cell in quotes";
      return [{ row, error }];
    }
    if (cells.some((cell) => /[\0\ufffd]/.test(cell))) {
      return [{ row, error: "A letter is broken. Write the text again" }];
    }
    const cellOf = (column: number) => withoutProtection(cells[column] ?? "");
    return [{ row, entry: toEntry(cellOf(first), cellOf(second)) }];
  });
  if (found.length === 0) throw new Error("The file has no entries.");
  return found;
}

/** Excel uses the semicolon where a number has a comma. The page reads both. */
const usualSeparator = () => ((1.5).toLocaleString().includes(",") ? ";" : ",");

export const writeRows = <T>(
  all: T[],
  { columns, toCells }: FileFormat<T>,
  separator: "," | ";" = usualSeparator(),
) => writeCsv([columns, ...all.map(toCells)], separator);
