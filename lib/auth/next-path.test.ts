import { describe, expect, it } from "vitest";
import { safeNextPath } from "./next-path";

describe("safeNextPath", () => {
  it("keeps paths on this site, with their query", () => {
    expect(safeNextPath("/tickets/42")).toBe("/tickets/42");
    expect(safeNextPath("/settings/users?cursor=abc")).toBe("/settings/users?cursor=abc");
  });

  it("refuses anything that could leave the site", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "evil", "", undefined, ["/x"]]) {
      expect(safeNextPath(bad)).toBe("/tickets");
    }
  });

  it("never sends people back to /login", () => {
    expect(safeNextPath("/login?next=/x")).toBe("/tickets");
  });
});
