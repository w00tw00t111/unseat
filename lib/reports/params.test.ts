import { describe, expect, it } from "vitest";
import { formatDuration, formatPercent, formatUsd, niceTicks } from "./format";
import { hasFieldFilters, parseReportParams, reportQuery } from "./params";

const NOW = Date.parse("2026-12-05T15:30:00Z");

describe("parseReportParams", () => {
  it("defaults to the last 30 whole days, grouped by category", () => {
    const p = parseReportParams({}, NOW);
    expect(p).toMatchObject({ range: "30d", fromDate: "2026-11-06", toDate: "2026-12-05", groupBy: "category" });
    expect(p.filters).toEqual({ from: "2026-11-06T00:00:00.000Z", to: "2026-12-06T00:00:00.000Z" });
  });

  it("reads presets, custom ranges and falls back on bad dates", () => {
    expect(parseReportParams({ range: "7d" }, NOW).fromDate).toBe("2026-11-29");
    expect(parseReportParams({ range: "custom", from: "2026-10-01", to: "2026-10-31" }, NOW)).toMatchObject({
      range: "custom",
      filters: { from: "2026-10-01T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" },
    });
    expect(parseReportParams({ range: "custom", from: "2026-10-31", to: "2026-10-01" }, NOW).range).toBe("30d");
    expect(parseReportParams({ range: "custom", from: "nope", to: "2026-10-01" }, NOW).range).toBe("30d");
  });

  it("reads built-in and custom field filters", () => {
    const p = parseReportParams(
      { priority: ["high", "urgent"], assignee: "none", "cf.device_type": "laptop", "cf.affected_apps": ["teams", "outlook"], tag: "vip", groupBy: "custom.device_type" },
      NOW,
    );
    expect(p.filters).toMatchObject({
      priority: ["high", "urgent"],
      assigneeId: ["none"],
      tag: "vip",
      custom: { device_type: "laptop", affected_apps: ["teams", "outlook"] },
    });
    expect(p.groupBy).toBe("custom.device_type");
    expect(hasFieldFilters(p.filters)).toBe(true);
    expect(hasFieldFilters(parseReportParams({}, NOW).filters)).toBe(false);
  });

  it("round-trips through reportQuery", () => {
    const p = parseReportParams({ range: "custom", from: "2026-10-01", to: "2026-10-31", status: "open", "cf.device_type": "laptop" }, NOW);
    const again = parseReportParams(Object.fromEntries(new URLSearchParams(reportQuery(p))), NOW);
    expect(again).toEqual(p);
  });
});

describe("formatting", () => {
  it("formats durations, percents and money", () => {
    expect(formatDuration(null)).toBe("–");
    expect(formatDuration(42)).toBe("42s");
    expect(formatDuration(45 * 60)).toBe("45m");
    expect(formatDuration(3.24 * 3600)).toBe("3.2h");
    expect(formatDuration(30 * 3600)).toBe("1.3d");
    expect(formatPercent(1 / 3)).toBe("33%");
    expect(formatPercent(null)).toBe("–");
    expect(formatUsd(0.0024)).toBe("$0.0024");
    expect(formatUsd(12.5)).toBe("$12.50");
    expect(formatUsd(null)).toBe("No price set");
  });

  it("makes round axis ticks that cover the maximum", () => {
    expect(niceTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(18)).toEqual([0, 5, 10, 15, 20]);
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(1)).toEqual([0, 1]);
  });
});
