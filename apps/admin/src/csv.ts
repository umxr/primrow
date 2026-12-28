/**
 * Reads the rows and cells of a CSV file. The place of a row is its number in Excel, so an empty
 * row counts, and a cell with two lines stays in one row.
 */
export function parseCsv(text: string, separator: "," | ";"): string[][] {
  // A cell in quotes can contain all characters, and "" is one quote.
  const cell = new RegExp(
    `(?:"((?:[^"]|"")*)")?([^${separator}\r\n]*)(${separator}|\r\n?|\n|$)`,
    "y",
  );
  const rows: string[][] = [[]];
  for (;;) {
    const [, quoted, rest = "", end] = cell.exec(text) ?? [];
    if (quoted === undefined && rest.startsWith('"')) {
      throw new Error(`In row ${rows.length}, a quote has no end. Correct the row in the file.`);
    }
    rows.at(-1)?.push((quoted ?? "").replaceAll('""', '"') + rest);
    if (!end) return rows;
    if (end !== separator) rows.push([]);
  }
}

/** A table program calculates a cell that starts with one of these. A file must not start a program. */
const CALCULATED = /^[=+\-@＝＋－＠]/;
/** The sign that `writeCsv` puts before such a cell. */
export const withoutProtection = (cell: string) =>
  cell.startsWith("'") && CALCULATED.test(cell.slice(1)) ? cell.slice(1) : cell;

export function writeCsv(rows: string[][], separator: "," | ";"): string {
  const write = (cell: string) =>
    `"${(CALCULATED.test(cell) ? `'${cell}` : cell).replaceAll('"', '""')}"`;
  // Without the byte order mark, Excel does not read the file as UTF-8.
  return `\ufeff${rows.map((row) => `${row.map(write).join(separator)}\r\n`).join("")}`;
}
