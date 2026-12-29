import { describe, expect, it } from "vitest";
import { parseCsv, withoutProtection, writeCsv } from "./csv.ts";

describe("parseCsv", () => {
  it.each<[string, string, "," | ";", string[][]]>([
    [
      "cells and rows",
      "a,b\nc,d",
      ",",
      [
        ["a", "b"],
        ["c", "d"],
      ],
    ],
    ["a semicolon", "a, b;c\n", ";", [["a, b", "c"], [""]]],
    ["each end of a line", "a\r\nb\rc\nd", ",", [["a"], ["b"], ["c"], ["d"]]],
    ["empty rows and cells", "a,\n\n,b", ",", [["a", ""], [""], ["", "b"]]],
    ["quotes", '"a, ""b""\r\nc",d', ",", [['a, "b"\r\nc', "d"]]],
    ["an empty cell in quotes", '"",a', ",", [["", "a"]]],
    ["a quote in a cell without quotes", '5" pipe,a', ",", [['5" pipe', "a"]]],
    ["text after the last quote", '"a"b,c', ",", [["ab", "c"]]],
    ["an empty file", "", ",", [[""]]],
  ])("reads %s", (_, text, separator, rows) => {
    expect(parseCsv(text, separator)).toEqual(rows);
  });

  it("tells the row of a quote without an end", () => {
    expect(() => parseCsv('a\n"b\nc"\n"d,e\nf', ",")).toThrow("In row 3,");
  });

  it("reads a large file fast", () => {
    const long = "x".repeat(500_000);
    const start = performance.now();
    expect(parseCsv(`"${long}",a`, ",")).toEqual([[long, "a"]]);
    expect(() => parseCsv(`"${long}`, ",")).toThrow("In row 1,");
    expect(parseCsv("a,b\n".repeat(200_000), ",")).toHaveLength(200_001);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("writeCsv", () => {
  it("gives back all cells", () => {
    const rows = [
      ["a, b", 'c "d"'],
      ["e; f", "two\nlines"],
      ["", " g "],
    ];
    for (const separator of [",", ";"] as const) {
      const text = writeCsv(rows, separator);
      expect(text.startsWith("\ufeff")).toBe(true);
      expect(parseCsv(text.slice(1), separator)).toEqual([...rows, [""]]);
    }
  });

  it("protects a cell that a table program calculates", () => {
    for (const cell of ["=1+1", "+1", "-1", "@a", "＝1"]) {
      const [[written = ""] = []] = parseCsv(writeCsv([[cell]], ",").slice(1), ",");
      expect(written).toBe(`'${cell}`);
      expect(withoutProtection(written)).toBe(cell);
    }
    expect(withoutProtection("'s-Gravenhage")).toBe("'s-Gravenhage");
  });
});
