// CSV for report exports, written by hand (Rule 13: no library for ~20 lines).
//
// Two jobs:
// 1. Quote values the RFC 4180 way, so commas, quotes and line breaks in a
//    category or a custom field don't break the columns.
// 2. Stop "formula injection". Excel and Google Sheets run a cell that starts
//    with = + - or @ as a formula. Categories, custom values and subjects can
//    come from customers' emails or the AI, so such cells get a leading
//    apostrophe, which spreadsheets show as plain text.

export type CsvValue = string | number | boolean | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  // Numbers are data, never formulas (a negative number must stay a number).
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  let text = String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A whole CSV file: one header row, then one row per record. Lines end with CRLF (RFC 4180). */
export function toCsv(header: string[], rows: CsvValue[][]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
