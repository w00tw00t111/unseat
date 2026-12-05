import { describe, expect, it } from "vitest";
import { BUILDER_METRIC_LIST } from "./catalog";

describe("report metric help text", () => {
  it("explains every metric in plain words, without column names", () => {
    for (const m of BUILDER_METRIC_LIST) {
      expect(m.help.length, m.id).toBeGreaterThan(20);
      // No database names like resolved_at or resolved_by = AI.
      expect(m.help, m.id).not.toMatch(/\b[a-z]+_[a-z_]+\b|=/);
    }
  });
});
