import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "./csv";

describe("csvCell", () => {
  it("leaves plain values alone and blanks out null", () => {
    expect(csvCell("Hardware")).toBe("Hardware");
    expect(csvCell(42)).toBe("42");
    expect(csvCell(-3.5)).toBe("-3.5");
    expect(csvCell(true)).toBe("true");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });

  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell("Printers, scanners")).toBe('"Printers, scanners"');
    expect(csvCell('The "big" one')).toBe('"The ""big"" one"');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
  });

  it("defuses text that a spreadsheet would run as a formula", () => {
    expect(csvCell("=HYPERLINK(\"http://evil.example\")")).toBe("\"'=HYPERLINK(\"\"http://evil.example\"\")\"");
    expect(csvCell("+1 laptop")).toBe("'+1 laptop");
    expect(csvCell("-drop")).toBe("'-drop");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
  });
});

describe("toCsv", () => {
  it("joins a header and rows with CRLF line endings", () => {
    expect(toCsv(["group", "created"], [["Hardware", 3], [null, 0]])).toBe("group,created\r\nHardware,3\r\n,0\r\n");
  });
});
