// Shape checks for the reporting catalog. The database test
// (catalog.db.test.ts) checks it against the real views.

import { describe, expect, it } from "vitest";
import { CATALOG, catalogView, qualifiedName, renderColumnReference } from "./catalog";

describe("reporting catalog shape", () => {
  it("names every view once", () => {
    const names = CATALOG.map(qualifiedName);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(CATALOG.map((v) => [qualifiedName(v), v] as const))("%s is well formed", (_name, view) => {
    expect(view.grain.length).toBeGreaterThan(0);
    expect(view.description.length).toBeGreaterThan(0);
    const columnNames = view.columns.map((c) => c.name);
    expect(new Set(columnNames).size).toBe(columnNames.length);
    for (const col of view.columns) {
      expect(col.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(col.description.trim().length).toBeGreaterThan(0);
    }
    // Keys are real columns.
    expect(view.keys.length).toBeGreaterThan(0);
    for (const key of view.keys) expect(columnNames).toContain(key);
    if (view.dynamicColumnsAfter) expect(columnNames.at(-1)).toBe(view.dynamicColumnsAfter);
  });

  it("keeps personal data out of the default schema", () => {
    const pii = ["requester_email", "requester_name", "email", "summary", "body_text", "custom", "input_summary", "output", "error"];
    for (const view of CATALOG.filter((v) => v.schema === "reporting")) {
      for (const col of view.columns) expect(pii, `${qualifiedName(view)}.${col.name}`).not.toContain(col.name);
    }
  });

  it("looks views up by qualified name", () => {
    expect(catalogView("reporting.tickets")?.keys).toEqual(["id"]);
    expect(catalogView("reporting.nope")).toBeUndefined();
  });

  it("renders a column reference that mentions every column", () => {
    const md = renderColumnReference();
    for (const view of CATALOG) {
      expect(md).toContain(`#### \`${qualifiedName(view)}\``);
      for (const col of view.columns) expect(md).toContain(`| \`${col.name}\` |`);
    }
  });
});
