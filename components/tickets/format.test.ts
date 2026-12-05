import { describe, expect, it } from "vitest";
import { timeAgo } from "./format";

describe("timeAgo", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  it("uses short units", () => {
    expect(timeAgo("2026-12-05T11:59:30Z", now)).toBe("just now");
    expect(timeAgo("2026-12-05T11:55:00Z", now)).toBe("5m");
    expect(timeAgo("2026-12-05T09:00:00Z", now)).toBe("3h");
    expect(timeAgo("2026-12-03T12:00:00Z", now)).toBe("2d");
    expect(timeAgo("2026-11-01T12:00:00Z", now)).toBe("Nov 1");
  });
});
