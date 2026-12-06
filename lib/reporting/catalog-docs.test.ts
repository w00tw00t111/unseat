// The column reference at the end of docs/reporting-views.md is generated
// from lib/reporting/catalog.ts, so the docs can't drift from the views.
//
// After changing the catalog, regenerate it with:
//   UPDATE_REPORTING_DOCS=1 npx vitest run lib/reporting/catalog-docs.test.ts
// (PowerShell: $env:UPDATE_REPORTING_DOCS=1; npx vitest run lib/reporting/catalog-docs.test.ts)

import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderColumnReference } from "./catalog";

const DOC = "docs/reporting-views.md";
const START = "<!-- column-reference:start -->";
const END = "<!-- column-reference:end -->";

describe("docs/reporting-views.md column reference", () => {
  it("matches the catalog", () => {
    const doc = readFileSync(DOC, "utf8").replace(/\r\n/g, "\n");
    const a = doc.indexOf(START);
    const b = doc.indexOf(END);
    expect(a, "start marker").toBeGreaterThanOrEqual(0);
    expect(b, "end marker").toBeGreaterThan(a);
    const expected = `\n\n${renderColumnReference()}\n`;
    if (process.env.UPDATE_REPORTING_DOCS) {
      writeFileSync(DOC, doc.slice(0, a + START.length) + expected + doc.slice(b));
      return;
    }
    expect(doc.slice(a + START.length, b)).toBe(expected);
  });
});
