import { describe, expect, it } from "vitest";
import { defaultViewId, formatViewCount } from "./view-format";

describe("formatViewCount", () => {
  it("shows counts up to 999 as they are, with no separator needed", () => {
    expect(formatViewCount(0)).toBe("0");
    expect(formatViewCount(999)).toBe("999");
  });
  it("caps anything above 999 so the sidebar column never grows", () => {
    expect(formatViewCount(1000)).toBe("999+");
    expect(formatViewCount(12_345)).toBe("999+");
  });
});

describe("defaultViewId", () => {
  const v = (id: string, hidden = false, isDefault = false) => ({ id, hidden, isDefault });
  it("picks the starred view", () => {
    expect(defaultViewId([v("a"), v("b", false, true)])).toBe("b");
  });
  it("falls back to the first view that isn't hidden", () => {
    expect(defaultViewId([v("a", true), v("b"), v("c")])).toBe("b");
  });
  it("ignores a starred view that is hidden", () => {
    expect(defaultViewId([v("a", true, true), v("b")])).toBe("b");
  });
  it("is null when every view is hidden", () => {
    expect(defaultViewId([v("a", true)])).toBeNull();
  });
});
